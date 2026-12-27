<div align="center">
  <img src="docs/icon.svg" alt="" width="96" height="96">

  # Giga-Share

  **Dateien direkt von Gerät zu Gerät – an eins oder an viele gleichzeitig.**

  Ohne Cloud, ohne Konto, ohne Größengrenze.
  Windows · macOS · Linux · Android · Android TV

  [**Download**](https://github.com/Emre1001/Giga-Share/releases/latest) · [Website](https://emre1001.github.io/Giga-Share/) · [Protokoll](ARCHITECTURE.md)

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/send-dark-1600.webp">
    <img src="docs/img/send-light-1600.webp" alt="Giga-Share: Geräte in der Nähe und Kontakte" width="820">
  </picture>
</div>

## Was die App kann

**Senden**
- Dateien und ganze Ordner, im WLAN oder über einen Kontaktcode quer über die Welt
- An mehrere Geräte auf einmal: am Handy gedrückt halten, am PC Strg-Klick
- Die Empfänger reichen sich Teile weiter, damit alle schneller fertig sind
- Abgebrochene Übertragungen machen dort weiter, wo sie waren
- Ohne gemeinsames WLAN: der Computer öffnet einen Hotspot, das Handy scannt den QR-Code

**Schreiben und anrufen**
- Nachrichten, Sprachnachrichten, Antworten, Reaktionen, alle Emojis
- Eigene Sticker mit Hintergrund-Entferner, Zeichnen, Text und Bildern
- Gruppen: ist jemand offline, bringt ein anderes Mitglied die Nachricht hin
- Sprach- und Videoanrufe (1:1) mit Geräuschunterdrückung und Push-to-Talk

**Kontrolle**
- Jede Anfrage wird gefragt; enge Freunde kannst du freischalten
- Kontakte mit Profilbild, Spitzname und Symbol des Geräts
- Eigene Oberfläche für den Fernseher, komplett mit der Fernbedienung bedienbar
- Deutsch, English, Türkçe · Hell, Dunkel, System

## Installation

Alle Dateien liegen beim [neuesten Release](https://github.com/Emre1001/Giga-Share/releases/latest).

| System | Datei | Hinweis |
|---|---|---|
| Windows 10/11 | `Giga-Share-Setup.exe`, `.msi` oder `Giga-Share-Portable.zip` | SmartScreen: „Weitere Informationen“ → „Trotzdem ausführen“ |
| macOS (Apple & Intel) | `Giga-Share.dmg` | Nicht von Apple beglaubigt: nach dem ersten Versuch unter Datenschutz & Sicherheit „Dennoch öffnen“ |
| Linux | `.AppImage`, `.deb`, `.rpm` | AppImage vorher ausführbar machen: `chmod +x` |
| Android & Android TV | `Giga-Share.apk` | Installation aus dem Browser einmal erlauben |

Ab Version 1.2 aktualisiert sich die App selbst (macOS, `.deb`, `.rpm` und Portable: über die Release-Seite).

## Sicherheit, ehrlich

- TLS 1.3 direkt zwischen den Geräten. Zwischen Geräten ab 1.2.5 zusätzlich mit hybridem Schlüsseltausch (X25519 + ML-KEM-768) gegen spätere Quantenrechner; mit älteren Versionen nur X25519.
- Die Identität eines Geräts ist ein Ed25519-Schlüssel.
- Ist keine direkte Verbindung möglich, leitet ein Relay die verschlüsselten Daten weiter.
- Nachrichten, Kontakte und Medien liegen versiegelt (AES-256-GCM) auf dem Gerät; unter Windows ist der Schlüssel an dein Benutzerkonto gebunden. Empfangene Dateien liegen normal in deinem Download-Ordner.
- Niemand kann für 100 Jahre garantieren. Verwendet werden aktuelle, öffentlich geprüfte Verfahren.

## Selbst bauen

Gebraucht werden Node.js 20+ und Rust stable; für Android zusätzlich JDK 17, Android SDK und NDK.

```bash
npm install
npx tauri dev                                        # entwickeln
npx tauri build                                      # Paket für das eigene System
cargo test --manifest-path src-tauri/Cargo.toml      # Tests
./build-all.sh [linux|windows|android]               # alles auf einem Linux-Rechner → dist-apps/
```

Ein Tag `v{Version}` baut auf GitHub Actions Windows, macOS, Linux und Android und hängt alles an das Release ([build-all.yml](.github/workflows/build-all.yml)). macOS lässt sich nur auf einem Mac bauen.

## Aufbau

| Ordner | Inhalt |
|---|---|
| `src/` | Oberfläche (React) |
| `src-tauri/src/` | Kern (Rust): Entdecken, Übertragen, Nachrichten, Anrufe, Verschlüsselung |
| `src-tauri/gen/android/` | Android-Projekt |
| `docs/` | Website (GitHub Pages) |

Lizenz: [GPL-3.0](LICENSE)
