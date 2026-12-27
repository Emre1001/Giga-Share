//! Encryption beyond the defaults.
//!
//! Connections: TLS 1.3 with the hybrid key exchange X25519MLKEM768, so that recorded traffic stays
//! unreadable even for a quantum computer (an attacker has to break both X25519 and ML-KEM), and 256-bit
//! ciphers first. Versions before 1.2.5 do not know the hybrid and keep using X25519.
//!
//! On disk: messages, friends, groups, stickers and recordings are sealed with AES-256-GCM under a random key
//! of this installation. On Windows that key only opens for the same Windows user.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use libcrux_ml_kem::mlkem768::{self, MlKem768Ciphertext, MlKem768KeyPair, MlKem768PublicKey};
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use ring::rand::{SecureRandom, SystemRandom};
use rustls::crypto::ring::kx_group::X25519;
use rustls::crypto::{ActiveKeyExchange, CompletedKeyExchange, CryptoProvider, SharedSecret, SupportedKxGroup};
use rustls::{CipherSuite, Error, NamedGroup, PeerMisbehaved, ProtocolVersion};
use serde::de::DeserializeOwned;
use serde::Serialize;

// ─── Connections ────────────────────────────────────────────────────────────

const EK_LEN: usize = 1184;
const CT_LEN: usize = 1088;

/// The provider for every endpoint of the app.
pub fn provider() -> Arc<CryptoProvider> {
    let mut p = rustls::crypto::ring::default_provider();
    p.kx_groups.insert(0, &Hybrid);
    p.cipher_suites.sort_by_key(|s| match s.suite() {
        CipherSuite::TLS13_AES_256_GCM_SHA384 => 0,
        CipherSuite::TLS13_CHACHA20_POLY1305_SHA256 => 1,
        _ => 2,
    });
    Arc::new(p)
}

fn random<const N: usize>() -> Result<[u8; N], Error> {
    let mut out = [0; N];
    SystemRandom::new().fill(&mut out).map_err(|_| Error::FailedToGetRandomBytes)?;
    Ok(out)
}

fn bad_share() -> Error {
    PeerMisbehaved::InvalidKeyShare.into()
}

fn joined(a: &[u8], b: &[u8]) -> Vec<u8> {
    [a, b].concat()
}

/// X25519MLKEM768 (draft-ietf-tls-ecdhe-mlkem): in shares and secret the ML-KEM part comes first.
#[derive(Debug)]
struct Hybrid;

impl SupportedKxGroup for Hybrid {
    fn start(&self) -> Result<Box<dyn ActiveKeyExchange>, Error> {
        let classical = X25519.start()?;
        let keys = mlkem768::generate_key_pair(random()?);
        let share = joined(keys.public_key().as_slice(), classical.pub_key());
        Ok(Box::new(Active { keys, share, classical }))
    }

    /// The server side: it encapsulates to the client's key.
    fn start_and_complete(&self, peer: &[u8]) -> Result<CompletedKeyExchange, Error> {
        let (ek, x) = peer.split_at_checked(EK_LEN).ok_or_else(bad_share)?;
        let ek = MlKem768PublicKey::try_from(ek).map_err(|_| bad_share())?;
        if !mlkem768::validate_public_key(&ek) {
            return Err(bad_share());
        }
        let (ciphertext, pq) = mlkem768::encapsulate(&ek, random()?);
        let classical = X25519.start_and_complete(x)?;
        Ok(CompletedKeyExchange {
            group: NamedGroup::X25519MLKEM768,
            pub_key: joined(ciphertext.as_slice(), &classical.pub_key),
            secret: SharedSecret::from(joined(&pq, classical.secret.secret_bytes())),
        })
    }

    fn name(&self) -> NamedGroup {
        NamedGroup::X25519MLKEM768
    }

    fn usable_for_version(&self, version: ProtocolVersion) -> bool {
        version == ProtocolVersion::TLSv1_3
    }
}

struct Active {
    keys: MlKem768KeyPair,
    share: Vec<u8>,
    classical: Box<dyn ActiveKeyExchange>,
}

impl ActiveKeyExchange for Active {
    fn complete(self: Box<Self>, peer: &[u8]) -> Result<SharedSecret, Error> {
        let (ciphertext, x) = peer.split_at_checked(CT_LEN).ok_or_else(bad_share)?;
        let ciphertext = MlKem768Ciphertext::try_from(ciphertext).map_err(|_| bad_share())?;
        let pq = mlkem768::decapsulate(self.keys.private_key(), &ciphertext);
        let classical = self.classical.complete(x)?;
        Ok(SharedSecret::from(joined(&pq, classical.secret_bytes())))
    }

    // Offered next to the hybrid share, so that an older peer needs no second round trip.
    fn hybrid_component(&self) -> Option<(NamedGroup, &[u8])> {
        Some((NamedGroup::X25519, self.classical.pub_key()))
    }

    fn complete_hybrid_component(self: Box<Self>, peer: &[u8]) -> Result<SharedSecret, Error> {
        self.classical.complete(peer)
    }

    fn pub_key(&self) -> &[u8] {
        &self.share
    }

    fn group(&self) -> NamedGroup {
        NamedGroup::X25519MLKEM768
    }
}

// ─── Files ──────────────────────────────────────────────────────────────────

const SEALED: &[u8] = b"GSE1";
const KEY_FILE: &str = "data.key";
const WRAPPED: &[u8] = b"DPAPI1";

/// Seals and opens what the app keeps. Cheap to clone.
#[derive(Clone)]
pub struct Vault {
    /// `None` if the key file could not be read just now: then nothing is written.
    key: Option<Arc<LessSafeKey>>,
}

impl Vault {
    /// `bind_to_user`: only this user account can open the key (not for portable installations).
    pub fn load(dir: &Path, bind_to_user: bool) -> Self {
        let key = load_key(&dir.join(KEY_FILE), bind_to_user)
            .map_err(|e| log::error!("{KEY_FILE}: {e}"))
            .ok()
            .and_then(|k| UnboundKey::new(&AES_256_GCM, &k).ok())
            .map(|k| Arc::new(LessSafeKey::new(k)));
        Self { key }
    }

    fn seal(&self, plain: &[u8]) -> Result<Vec<u8>, String> {
        let key = self.key.as_ref().ok_or("The encryption key is not available")?;
        let nonce: [u8; NONCE_LEN] = random().map_err(|e| e.to_string())?;
        let mut body = plain.to_vec();
        key.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(SEALED), &mut body).map_err(|_| "Encryption failed")?;
        Ok([SEALED, &nonce, &body].concat())
    }

    fn unseal(&self, data: &[u8]) -> Option<Vec<u8>> {
        let rest = data.strip_prefix(SEALED)?;
        let (nonce, body) = rest.split_at_checked(NONCE_LEN)?;
        let mut body = body.to_vec();
        let len = self.key.as_ref()?.open_in_place(Nonce::try_assume_unique_for_key(nonce).ok()?, Aad::from(SEALED), &mut body).ok()?.len();
        body.truncate(len);
        Some(body)
    }

    /// The contents of a file; one from before 1.2.5 is returned as it is. A file that cannot be opened is
    /// set aside instead of being overwritten later.
    pub fn read(&self, path: &Path) -> Option<Vec<u8>> {
        let data = std::fs::read(path).ok()?;
        if !data.starts_with(SEALED) {
            return Some(data);
        }
        let plain = self.unseal(&data);
        if plain.is_none() && self.key.is_some() {
            log::error!("{} cannot be opened; keeping it aside", path.display());
            let _ = std::fs::rename(path, aside(path));
        }
        plain
    }

    pub fn write(&self, path: &Path, plain: &[u8]) -> Result<(), String> {
        let tmp = path.with_extension("tmp");
        crate::state::write_private(&tmp, &self.seal(plain)?).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, path).map_err(|e| e.to_string())
    }

    pub fn read_json<T: DeserializeOwned>(&self, path: &Path) -> Option<T> {
        serde_json::from_slice(&self.read(path)?).ok()
    }

    pub fn write_json<T: Serialize>(&self, path: &Path, value: &T) -> Result<(), String> {
        self.write(path, &serde_json::to_vec(value).map_err(|e| e.to_string())?)
    }

    /// Seals what an older version left in the clear.
    pub fn seal_existing(&self, path: &Path) {
        if let Ok(data) = std::fs::read(path) {
            if !data.starts_with(SEALED) {
                if let Err(e) = self.write(path, &data) {
                    log::warn!("{}: {e}", path.display());
                }
            }
        }
    }
}

fn aside(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".unreadable");
    path.with_file_name(name)
}

fn load_key(path: &Path, bind_to_user: bool) -> Result<Vec<u8>, String> {
    match std::fs::read(path) {
        Ok(data) => {
            let key = match data.strip_prefix(WRAPPED) {
                Some(blob) => unwrap(blob),
                None => Some(data),
            };
            match key.filter(|k| k.len() == 32) {
                Some(k) => return Ok(k),
                // Copied to another account, or damaged: keep it and start anew.
                None => std::fs::rename(path, aside(path)).map_err(|e| e.to_string())?,
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    let key = random::<32>().map_err(|e| e.to_string())?.to_vec();
    let stored = match bind_to_user.then(|| wrap(&key)).flatten() {
        Some(blob) => joined(WRAPPED, &blob),
        None => key.clone(),
    };
    crate::state::write_private(path, &stored).map_err(|e| e.to_string())?;
    Ok(key)
}

/// Windows ties the key to the user account (DPAPI).
#[cfg(windows)]
fn dpapi(data: &[u8], protect: bool) -> Option<Vec<u8>> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    // SAFETY: `input` outlives the call and is only read; `out` is allocated by the system and freed here.
    unsafe {
        let ok = if protect {
            CryptProtectData(&input, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        } else {
            CryptUnprotectData(&input, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        };
        if ok == 0 || out.pbData.is_null() {
            return None;
        }
        let result = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData.cast());
        Some(result)
    }
}

#[cfg(windows)]
fn wrap(key: &[u8]) -> Option<Vec<u8>> {
    dpapi(key, true)
}
#[cfg(windows)]
fn unwrap(blob: &[u8]) -> Option<Vec<u8>> {
    dpapi(blob, false)
}
/// Elsewhere the key is protected by the file permissions and the app's own storage.
#[cfg(not(windows))]
fn wrap(_: &[u8]) -> Option<Vec<u8>> {
    None
}
#[cfg(not(windows))]
fn unwrap(_: &[u8]) -> Option<Vec<u8>> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use iroh::endpoint::presets;
    use iroh::{Endpoint, EndpointAddr, RelayMode};

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("gs-vault-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn hybrid_both_sides_agree() {
        let client = Hybrid.start().unwrap();
        assert_eq!(client.pub_key().len(), EK_LEN + 32);
        let server = Hybrid.start_and_complete(client.pub_key()).unwrap();
        assert_eq!(server.pub_key.len(), CT_LEN + 32);
        let ours = client.complete(&server.pub_key).unwrap();
        assert_eq!(ours.secret_bytes(), server.secret.secret_bytes());
        assert_eq!(ours.secret_bytes().len(), 64);
        assert!(Hybrid.start_and_complete(&[0; 40]).is_err());
    }

    #[test]
    fn older_peers_can_take_the_classical_share() {
        let client = Hybrid.start().unwrap();
        let (group, share) = client.hybrid_component().unwrap();
        assert_eq!(group, NamedGroup::X25519);
        let server = X25519.start_and_complete(share).unwrap();
        let ours = client.complete_hybrid_component(&server.pub_key).unwrap();
        assert_eq!(ours.secret_bytes(), server.secret.secret_bytes());
    }

    async fn connects(a: Arc<CryptoProvider>, b: Arc<CryptoProvider>) -> bool {
        let bind = |p| Endpoint::builder(presets::Minimal).crypto_provider(p).relay_mode(RelayMode::Disabled).alpns(vec![b"t".to_vec()]).bind();
        let (a, b) = (bind(a).await.unwrap(), bind(b).await.unwrap());
        let port = b.bound_sockets().iter().find(|s| s.is_ipv4()).unwrap().port();
        let addr = EndpointAddr::new(b.id()).with_ip_addr(([127, 0, 0, 1], port).into());
        let b2 = b.clone();
        let server = tokio::spawn(async move {
            let conn = b2.accept().await?.await.ok()?;
            conn.closed().await;
            Some(())
        });
        let ok = match tokio::time::timeout(std::time::Duration::from_secs(10), a.connect(addr, b"t")).await {
            Ok(Ok(conn)) => {
                conn.close(0u32.into(), b"done");
                true
            }
            _ => false,
        };
        a.close().await;
        server.abort();
        ok
    }

    #[tokio::test]
    async fn endpoints_use_the_hybrid_and_still_reach_older_ones() {
        let only_hybrid = || {
            let mut p = (*provider()).clone();
            p.kx_groups.truncate(1);
            Arc::new(p)
        };
        let old = || Arc::new(rustls::crypto::ring::default_provider());
        assert!(connects(only_hybrid(), provider()).await, "the hybrid works end to end");
        assert!(connects(provider(), old()).await, "new dials old");
        assert!(connects(old(), provider()).await, "old dials new");
        assert!(!connects(only_hybrid(), old()).await, "the check above really used the hybrid");
    }

    #[test]
    fn files_are_sealed_and_old_ones_migrated() {
        let dir = temp();
        let vault = Vault::load(&dir, false);
        let file = dir.join("messages.json");
        std::fs::write(&file, b"[\"hello\"]").unwrap();
        assert_eq!(vault.read(&file).unwrap(), b"[\"hello\"]");
        vault.seal_existing(&file);
        let on_disk = std::fs::read(&file).unwrap();
        assert!(on_disk.starts_with(SEALED) && !on_disk.windows(5).any(|w| w == b"hello"));
        assert_eq!(Vault::load(&dir, false).read_json::<Vec<String>>(&file).unwrap(), ["hello"]);
        // A changed byte is noticed, and the file is kept.
        let mut broken = on_disk.clone();
        *broken.last_mut().unwrap() ^= 1;
        std::fs::write(&file, &broken).unwrap();
        assert!(vault.read(&file).is_none());
        assert!(dir.join("messages.json.unreadable").exists() && !file.exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(windows)]
    #[test]
    fn the_key_is_bound_to_the_windows_user() {
        let dir = temp();
        let vault = Vault::load(&dir, true);
        vault.write(&dir.join("a"), b"x").unwrap();
        assert!(std::fs::read(dir.join(KEY_FILE)).unwrap().starts_with(WRAPPED));
        assert_eq!(Vault::load(&dir, true).read(&dir.join("a")).unwrap(), b"x");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Wire format against another implementation (OpenSSL in Node). Run by hand:
    /// `GS_PEM_DIR=… GS_PORT=… cargo test openssl -- --ignored`
    #[test]
    #[ignore]
    fn openssl_agrees_on_the_hybrid() {
        use rustls::pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer, ServerName};
        let dir = PathBuf::from(std::env::var("GS_PEM_DIR").unwrap());
        let port: u16 = std::env::var("GS_PORT").unwrap().parse().unwrap();
        let cert = CertificateDer::from_pem_file(dir.join("cert.pem")).unwrap();
        let tls13 = &[&rustls::version::TLS13];
        let exchange = |stream: &mut dyn ReadWrite| {
            stream.write_all(b"ping\n").unwrap();
            let mut got = [0; 5];
            stream.read_exact(&mut got).unwrap();
            assert_eq!(&got, b"ping\n");
        };

        // We are the client; OpenSSL listens on `port`.
        let mut roots = rustls::RootCertStore::empty();
        roots.add(cert.clone()).unwrap();
        let config = rustls::ClientConfig::builder_with_provider(provider()).with_protocol_versions(tls13).unwrap().with_root_certificates(roots).with_no_client_auth();
        let mut conn = rustls::ClientConnection::new(Arc::new(config), ServerName::try_from("localhost").unwrap()).unwrap();
        let mut socket = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        exchange(&mut rustls::Stream::new(&mut conn, &mut socket));
        assert_eq!(conn.negotiated_key_exchange_group().unwrap().name(), NamedGroup::X25519MLKEM768);

        // We are the server; OpenSSL connects to `port + 1`.
        let key = PrivateKeyDer::from_pem_file(dir.join("key.pem")).unwrap();
        let config = rustls::ServerConfig::builder_with_provider(provider()).with_protocol_versions(tls13).unwrap().with_no_client_auth().with_single_cert(vec![cert], key).unwrap();
        let listener = std::net::TcpListener::bind(("127.0.0.1", port + 1)).unwrap();
        std::fs::write(dir.join("listening"), b"").unwrap();
        let (mut socket, _) = listener.accept().unwrap();
        let mut conn = rustls::ServerConnection::new(Arc::new(config)).unwrap();
        exchange(&mut rustls::Stream::new(&mut conn, &mut socket));
        assert_eq!(conn.negotiated_key_exchange_group().unwrap().name(), NamedGroup::X25519MLKEM768);
    }

    trait ReadWrite: std::io::Read + std::io::Write {}
    impl<T: std::io::Read + std::io::Write> ReadWrite for T {}
}
