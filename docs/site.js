/* Giga-Share website: languages, theme, downloads and the lock with one line per device. */
(function () {
  'use strict';
  var REPO = 'Emre1001/Giga-Share';
  var reduce = matchMedia('(prefers-reduced-motion: reduce)');

  /* ---------- languages: [de, en, tr] ---------- */
  var T = {
    'skip': ['Zum Inhalt', 'Skip to content', 'İçeriğe geç'],
    'nav.app': ['Die App', 'The app', 'Uygulama'],
    'nav.download': ['Download', 'Download', 'İndir'],
    'nav.faq': ['Fragen', 'Questions', 'Sorular'],
    'hero.a': ['Direkt', 'Straight', 'Doğrudan'],
    'hero.em': ['rüber.', 'across.', 'karşıya.'],
    'hero.lead': ['Dateien und Ordner gehen von Gerät zu Gerät – an eins oder an viele gleichzeitig. Ohne Cloud, ohne Konto, ohne Größengrenze.', 'Files and folders go from device to device – to one or to many at once. No cloud, no account, no size limit.', 'Dosyalar ve klasörler cihazdan cihaza gider – tek bir cihaza veya aynı anda birçoğuna. Bulut yok, hesap yok, boyut sınırı yok.'],
    'hero.source': ['Quellcode', 'Source code', 'Kaynak kodu'],
    'hero.trust': ['Kostenlos und Open Source (GPL-3.0). Für Windows, macOS, Linux, Android und Android TV.', 'Free and open source (GPL-3.0). For Windows, macOS, Linux, Android and Android TV.', 'Ücretsiz ve açık kaynak (GPL-3.0). Windows, macOS, Linux, Android ve Android TV için.'],
    'demo.title': ['Einmal tippen, an alle.', 'Tap once, send to all.', 'Bir kez dokun, herkese gönder.'],
    'demo.sub': ['Wähle Geräte aus. So teilt sich die Leitung auch in der App.', 'Pick devices. The line splits the same way in the app.', 'Cihaz seç. Uygulamada da hat böyle dallanır.'],
    'demo.send': ['Senden', 'Send', 'Gönder'],
    'demo.again': ['Noch einmal', 'Once more', 'Bir daha'],
    'demo.none': ['Wähle oben ein Gerät aus.', 'Pick a device above.', 'Yukarıdan bir cihaz seç.'],
    'demo.phone': ['Handy', 'Phone', 'Telefon'],
    'demo.tv': ['Fernseher', 'TV', 'Televizyon'],
    'demo.file': ['Urlaub.zip', 'Holiday.zip', 'Tatil.zip'],
    'demo.status': ['An {n} Geräte angekommen', 'Arrived on {n} devices', '{n} cihaza ulaştı'],
    'app.title': ['So sieht sie aus.', 'This is it.', 'İşte böyle.'],
    's1.title': ['Mehrere auf einmal', 'Several at once', 'Aynı anda birkaçı'],
    's1.text': ['Am Handy gedrückt halten, am PC Strg gedrückt halten, Geräte antippen, einmal senden. Die Empfänger reichen sich Teile weiter, damit alle schneller fertig sind.', 'Long-press on a phone, hold Ctrl on a computer, tap the devices, send once. Receivers pass parts on to each other so everyone finishes sooner.', 'Telefonda basılı tut, bilgisayarda Ctrl tuşunu basılı tut, cihazlara dokun, bir kez gönder. Alıcılar parçaları birbirine aktarır, herkes daha çabuk bitirir.'],
    's2.title': ['Schreiben und anrufen', 'Write and call', 'Yaz ve ara'],
    's2.text': ['Nachrichten, Sprachnachrichten, Emojis, eigene Sticker, Antworten und Reaktionen. Sprach- und Videoanrufe mit Geräuschunterdrückung. Alles Ende-zu-Ende-verschlüsselt.', 'Messages, voice messages, emojis, your own stickers, replies and reactions. Voice and video calls with noise cancelling. All end-to-end encrypted.', 'Mesajlar, sesli mesajlar, emojiler, kendi çıkartmaların, yanıtlar ve tepkiler. Gürültü engellemeli sesli ve görüntülü arama. Hepsi uçtan uca şifreli.'],
    's3.title': ['Auch auf dem Fernseher', 'On the TV too', 'Televizyonda da'],
    's3.text': ['Android TV bekommt eine eigene Oberfläche mit großer Schrift, die sich ganz mit der Fernbedienung bedienen lässt. Senden und Empfangen wie überall sonst.', 'Android TV gets its own interface with large type that works entirely with the remote. Send and receive as everywhere else.', 'Android TV’nin büyük yazılı, tamamen kumandayla kullanılan kendi arayüzü var. Her yerdeki gibi gönder ve al.'],
    'more.title': ['Was noch drin ist.', 'What else is in it.', 'Başka neler var.'],
    'r1.t': ['Im WLAN oder quer über die Welt', 'On your Wi-Fi or across the world', 'Aynı Wi-Fi’da veya dünyanın öbür ucunda'],
    'r1.p': ['Geräte im selben Netz finden sich von selbst. Weiter weg reicht ein Kontaktcode. Ohne gemeinsames WLAN öffnet der Computer selbst einen Hotspot.', 'Devices on the same network find each other. Further away, a contact code is enough. Without shared Wi-Fi the computer opens its own hotspot.', 'Aynı ağdaki cihazlar birbirini kendiliğinden bulur. Uzaktaysa bir kişi kodu yeter. Ortak Wi-Fi yoksa bilgisayar kendi erişim noktasını açar.'],
    'r2.t': ['Gruppen, die sich helfen', 'Groups that help each other', 'Birbirine yardım eden gruplar'],
    'r2.p': ['Ist jemand gerade offline, bringt ein anderes Mitglied der Gruppe die Nachricht hin, sobald beide erreichbar sind.', 'If someone is offline, another member of the group delivers the message once the two can reach each other.', 'Biri çevrimdışıysa, gruptaki başka bir üye ikisi birbirine ulaşabildiğinde mesajı götürür.'],
    'r3.t': ['Du entscheidest, wer senden darf', 'You decide who may send', 'Kimin gönderebileceğine sen karar ver'],
    'r3.p': ['Jede Anfrage wird gefragt. Enge Freunde kannst du freischalten, dann wird direkt gespeichert. Übers Internet kommen standardmäßig nur Kontakte durch.', 'Every request asks first. You can let close friends through, then files are saved right away. Over the internet only contacts get through by default.', 'Her istek önce sana sorulur. Yakın arkadaşlara izin verirsen dosyalar doğrudan kaydedilir. İnternetten varsayılan olarak yalnızca kişiler ulaşır.'],
    'r4.t': ['Verschlüsselt, ohne Server dazwischen', 'Encrypted, no server in between', 'Şifreli, arada sunucu yok'],
    'r4.p': ['TLS 1.3 direkt zwischen den Geräten, ab Version 1.2.5 mit zusätzlichem Schlüsseltausch gegen spätere Quantenrechner. Ist keine direkte Verbindung möglich, leitet ein Relay nur die verschlüsselten Daten weiter.', 'TLS 1.3 straight between the devices, from version 1.2.5 with an extra key exchange against future quantum computers. When no direct link is possible, a relay forwards only the encrypted data.', 'Cihazlar arasında doğrudan TLS 1.3; 1.2.5 sürümünden itibaren gelecekteki kuantum bilgisayarlara karşı ek anahtar değişimiyle. Doğrudan bağlantı kurulamazsa bir aktarıcı yalnızca şifreli veriyi iletir.'],
    'r5.t': ['Bricht nichts ab', 'Nothing starts over', 'Yarıda kalmaz'],
    'r5.p': ['Reißt die Verbindung, macht Giga-Share dort weiter, wo sie war. Ordner behalten ihre Struktur.', 'When the connection drops, Giga-Share carries on where it was. Folders keep their structure.', 'Bağlantı koparsa Giga-Share kaldığı yerden devam eder. Klasörlerin yapısı korunur.'],
    'dl.title': ['Hol sie dir.', 'Get it.', 'İndir.'],
    'dl.win': ['Installer für Windows 10 und 11', 'Installer for Windows 10 and 11', 'Windows 10 ve 11 için kurucu'],
    'dl.mac': ['Für Apple- und Intel-Chips', 'For Apple and Intel chips', 'Apple ve Intel işlemciler için'],
    'dl.linux': ['AppImage, .deb und .rpm', 'AppImage, .deb and .rpm', 'AppImage, .deb ve .rpm'],
    'dl.android': ['APK für Handy, Tablet und TV', 'APK for phone, tablet and TV', 'Telefon, tablet ve TV için APK'],
    'dl.qr': ['Fürs Handy: Code scannen und dort die APK laden.', 'For your phone: scan the code and get the APK there.', 'Telefon için: kodu tara ve APK’yı orada indir.'],
    'h1.q': ['Windows zeigt „Der Computer wurde geschützt“', 'Windows says “Windows protected your PC”', 'Windows “Bilgisayarınız korundu” diyor'],
    'h1.a': ['Der Installer ist nicht mit einem gekauften Zertifikat signiert. Wähle „Weitere Informationen“ und dann „Trotzdem ausführen“. Prüfen kannst du die Datei über die SHA-256-Summe auf GitHub.', 'The installer is not signed with a paid certificate. Choose “More info”, then “Run anyway”. You can check the file against the SHA-256 sum on GitHub.', 'Kurucu ücretli bir sertifikayla imzalı değil. “Ek bilgi”yi, sonra “Yine de çalıştır”ı seç. Dosyayı GitHub’daki SHA-256 özetiyle doğrulayabilirsin.'],
    'h2.q': ['Mac: „kann nicht geöffnet werden“', 'Mac: “cannot be opened”', 'Mac: “açılamıyor”'],
    'h2.a': ['Die App ist nicht von Apple beglaubigt. Zieh sie in „Programme“, versuche sie zu öffnen, und erlaube sie danach unter Systemeinstellungen → Datenschutz & Sicherheit → „Dennoch öffnen“.', 'The app is not notarised by Apple. Drag it to Applications, try to open it, then allow it under System Settings → Privacy & Security → “Open Anyway”.', 'Uygulama Apple tarafından onaylı değil. Uygulamalar’a sürükle, açmayı dene, sonra Sistem Ayarları → Gizlilik ve Güvenlik → “Yine de Aç” ile izin ver.'],
    'h3.q': ['Android fragt nach „unbekannten Apps“', 'Android asks about “unknown apps”', 'Android “bilinmeyen uygulamalar” diye soruyor'],
    'h3.a': ['Erlaube deinem Browser einmal, Apps zu installieren. Die App kommt nicht aus dem Play Store, deshalb fragt Android nach.', 'Allow your browser to install apps once. The app does not come from the Play Store, so Android asks.', 'Tarayıcına bir kez uygulama yükleme izni ver. Uygulama Play Store’dan gelmediği için Android sorar.'],
    'h4.q': ['Das AppImage startet nicht', 'The AppImage does not start', 'AppImage açılmıyor'],
    'h4.a': ['Mach die Datei zuerst ausführbar: chmod +x Giga-Share.AppImage', 'Make the file executable first: chmod +x Giga-Share.AppImage', 'Önce dosyayı çalıştırılabilir yap: chmod +x Giga-Share.AppImage'],
    'faq.title': ['Kurz gefragt.', 'Quick answers.', 'Kısa cevaplar.'],
    'f1.q': ['Was kostet das?', 'What does it cost?', 'Ücreti ne?'],
    'f1.a': ['Nichts. Kein Konto, keine Werbung, keine Bezahlversion. Der Quellcode ist offen unter der GPL-3.0.', 'Nothing. No account, no ads, no paid version. The source is open under GPL-3.0.', 'Ücretsiz. Hesap yok, reklam yok, ücretli sürüm yok. Kaynak kodu GPL-3.0 ile açık.'],
    'f2.q': ['Wo landen meine Dateien?', 'Where do my files go?', 'Dosyalarım nereye gidiyor?'],
    'f2.a': ['Nur auf den Geräten, an die du sie schickst. Es gibt keinen Speicher im Internet. Empfangene Dateien liegen unverschlüsselt in deinem Download-Ordner, wie jede andere Datei.', 'Only to the devices you send them to. There is no storage on the internet. Received files sit unencrypted in your download folder, like any other file.', 'Yalnızca gönderdiğin cihazlara. İnternette hiçbir depolama yok. Alınan dosyalar, diğer dosyalar gibi indirme klasöründe şifresiz durur.'],
    'f3.q': ['Gibt es eine App fürs iPhone?', 'Is there an iPhone app?', 'iPhone uygulaması var mı?'],
    'f3.a': ['Nein, noch nicht. AirDrop wird ebenfalls nicht unterstützt, weil dafür Apples eigene WLAN-Technik nötig ist.', 'No, not yet. AirDrop is not supported either, because it needs Apple’s own Wi-Fi technology.', 'Hayır, henüz yok. AirDrop da desteklenmiyor, çünkü Apple’ın kendi Wi-Fi teknolojisi gerekiyor.'],
    'f4.q': ['Muss ich alle Geräte aktualisieren?', 'Do I have to update every device?', 'Tüm cihazları güncellemem gerekiyor mu?'],
    'f4.a': ['Für Nachrichten, Anrufe, Gruppen und die neue Verschlüsselung ja. Ältere Versionen werden abgelehnt, solange du das in den Einstellungen nicht erlaubst.', 'For messages, calls, groups and the new encryption, yes. Older versions are refused unless you allow them in the settings.', 'Mesajlar, aramalar, gruplar ve yeni şifreleme için evet. Ayarlardan izin vermedikçe eski sürümler reddedilir.'],
    'f5.q': ['Wie kommen Updates?', 'How do updates arrive?', 'Güncellemeler nasıl gelir?'],
    'f5.a': ['Die App schaut auf GitHub nach und bietet an, die neue Version zu installieren. Du kannst sie auch überspringen oder die Prüfung abschalten.', 'The app looks on GitHub and offers to install the new version. You can skip it or turn the check off.', 'Uygulama GitHub’a bakar ve yeni sürümü yüklemeyi önerir. Atlayabilir veya denetimi kapatabilirsin.'],
    'foot.issue': ['Fehler melden', 'Report a problem', 'Sorun bildir'],
    'foot.privacy': ['Datenschutz', 'Privacy', 'Gizlilik'],
    'download.loading': ['Lade …', 'Loading …', 'Yükleniyor …'],
    'download.for': ['Für {os} laden', 'Download for {os}', '{os} için indir'],
    'download.all': ['Alle Downloads', 'All downloads', 'Tüm indirmeler'],
    'download.soon': ['Bald verfügbar', 'Coming soon', 'Yakında'],
    'download.none': ['Noch kein Release', 'No release yet', 'Henüz sürüm yok'],
    'download.apple': ['Apple Silicon', 'Apple Silicon', 'Apple Silicon'],
    'download.intel': ['Intel', 'Intel', 'Intel'],
    'download.notes': ['Release-Notizen', 'Release notes', 'Sürüm notları'],
    'download.ios': ['Für iPhone und iPad gibt es noch keine App', 'There is no iPhone or iPad app yet', 'Henüz iPhone ve iPad uygulaması yok'],
    'download.mobile': ['Öffne diese Seite am Computer', 'Open this page on a computer', 'Bu sayfayı bilgisayarda aç']
  };
  [['de', 'Deutsch'], ['en', 'English'], ['tr', 'Türkçe']].forEach(function (l, i) {
    var dict = {};
    Object.keys(T).forEach(function (k) { dict[k] = T[k][i]; });
    I18n.register(l[0], dict, { name: l[1] });
  });

  /* ---------- the lock with one line per device ---------- */
  var WIN = 'M3 5.548l7.065-.966v6.83H3V5.548zM3 12.588h7.065v6.862L3 18.505v-5.917zM11.235 4.45L21 3v8.412h-9.765V4.45zM11.235 12.588H21V21l-9.765-1.384v-7.028z';
  var APPLE = 'M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.8-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M13 3.5c.73-.83 1.94-1.46 2.94-1.5.13 1.17-.34 2.35-1.04 3.19-.69.85-1.83 1.51-2.95 1.42-.15-1.15.41-2.35 1.05-3.11z';
  var DROID = 'M17.523 15.34a1.003 1.003 0 010-2.007 1.003 1.003 0 010 2.006zm-11.046 0a1.003 1.003 0 010-2.007 1.003 1.003 0 010 2.006zm11.405-6.02l2.023-3.503a.42.42 0 00-.153-.573.42.42 0 00-.573.154l-2.047 3.544C15.53 8.098 13.83 7.588 12 7.588c-1.83 0-3.53.51-5.132 1.354L4.822 5.398a.42.42 0 00-.573-.154.42.42 0 00-.154.573l2.023 3.503C2.835 11.265.548 14.812.548 18.89h22.904c0-4.078-2.287-7.625-5.57-9.57z';
  var icon = function (d) { return '<svg viewBox="0 0 24 24"><path d="' + d + '"/></svg>'; };
  var TUX = '<svg viewBox="0 0 24 24"><path d="M4 4h16a1.6 1.6 0 0 1 1.6 1.6v12.8A1.6 1.6 0 0 1 20 20H4a1.6 1.6 0 0 1-1.6-1.6V5.6A1.6 1.6 0 0 1 4 4zm2.3 4.2L5.2 9.3l2.4 2.4-2.4 2.4 1.1 1.1 3.5-3.5zm5 6.1v1.6h6v-1.6z"/></svg>';
  var TV = '<svg viewBox="0 0 24 24"><mask id="tvcut"><rect width="24" height="24" fill="#fff"/><path d="' + DROID + '" transform="translate(8.5 9.6) scale(.66)" fill="#000" stroke="#000" stroke-width="5.2" stroke-linejoin="round"/></mask><g mask="url(#tvcut)"><path d="M2.6 3h18.8c.9 0 1.6.7 1.6 1.6v11.8c0 .9-.7 1.6-1.6 1.6H2.6c-.9 0-1.6-.7-1.6-1.6V4.6C1 3.7 1.7 3 2.6 3z"/><rect x="6.5" y="19.6" width="11" height="1.9" rx=".95"/></g><path d="' + DROID + '" transform="translate(8.5 9.6) scale(.66)"/></svg>';
  var DEVICES = [
    { name: 'Windows-PC', icon: icon(WIN), on: true, speed: 1.15 },
    { name: 'demo.phone', icon: icon(DROID), on: true, speed: .9, key: true },
    { name: 'MacBook', icon: icon(APPLE), on: true, speed: 1 },
    { name: 'Linux-PC', icon: TUX, on: false, speed: 1.3 },
    { name: 'demo.tv', icon: TV, on: false, speed: .75, key: true }
  ];
  var fan = document.querySelector('[data-fan]');
  var chips = document.querySelector('[data-chips]');
  var button = document.querySelector('[data-send]');
  var status = document.querySelector('[data-fan-status]');
  var NS = 'http://www.w3.org/2000/svg';
  var run = 0, progress = 0, state = 'open', frame = 0, shown = [], parts = null;
  var label = function (d) { return d.key ? I18n.t(d.name) : d.name; };

  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; return e; }
  function path(cls, d) { var p = document.createElementNS(NS, 'path'); p.setAttribute('class', cls); p.setAttribute('d', d); return p; }
  function hex(seed) { var s = '', x = seed; for (var i = 0; i < 2; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; s += '0123456789ABCDEF'[(x >> 16) & 15]; } return s; }

  function buildChips() {
    chips.textContent = '';
    chips.setAttribute('aria-label', I18n.t('demo.sub'));
    DEVICES.forEach(function (d) {
      var b = el('button', 'chip', d.icon.replace('tvcut', 'tvcut2').replace('url(#tvcut)', 'url(#tvcut2)') + '<span></span>');
      b.type = 'button';
      b.lastChild.textContent = label(d);
      b.setAttribute('aria-pressed', String(d.on));
      b.addEventListener('click', function () { d.on = !d.on; b.setAttribute('aria-pressed', String(d.on)); reset(); draw(); });
      chips.appendChild(b);
    });
  }

  function reset() { run++; cancelAnimationFrame(frame); progress = 0; state = 'open'; button.textContent = I18n.t('demo.send'); }

  function draw() {
    fan.textContent = '';
    shown = DEVICES.filter(function (d) { return d.on; });
    button.disabled = !shown.length;
    var inner = el('div', 'fan-inner');
    fan.appendChild(inner);
    var width = fan.clientWidth, narrow = width < 620;
    var n = shown.length, height = Math.max(200, n * 66), cy = height / 2;
    inner.style.height = height + 'px';
    var labelW = narrow ? Math.max(118, width * .42) : 220;
    var fileW = narrow ? 44 : 86;
    var lockX = fileW + (narrow ? 34 : Math.min(190, width * .2));
    var start = lockX + (narrow ? 26 : 32), end = width - labelW;
    var bend = Math.max(16, Math.min(150, (end - start) * .55));
    inner.style.setProperty('--label', labelW + 'px');

    var svg = document.createElementNS(NS, 'svg');
    var lead = 'M' + fileW + ' ' + cy + 'H' + (lockX - 32);
    svg.appendChild(path('track', lead));
    var fills = [], paths = [];
    shown.forEach(function (_, i) {
      var y = (i + .5) * (height / n);
      var d = 'M' + start + ' ' + cy + 'C' + (start + bend * .55) + ' ' + cy + ' ' + (start + bend * .45) + ' ' + y + ' ' + (start + bend) + ' ' + y + 'L' + end + ' ' + y;
      var g = document.createElementNS(NS, 'g');
      g.appendChild(path('track', d));
      var f = path('fill', d); f.setAttribute('pathLength', '1'); g.appendChild(f);
      svg.appendChild(g);
      fills.push({ g: g, f: f }); paths.push({ y: y, d: d });
    });
    inner.appendChild(svg);

    var dots = [];
    function dot(cls, d, delay, text) {
      var s = el('span', 'dot ' + cls);
      s.style.offsetPath = 'path("' + d + '")';
      s.style.animationDelay = delay + 's';
      if (text) s.textContent = text;
      inner.appendChild(s);
      return s;
    }
    if (n) for (var k = 0; k < 3; k++) dot('raw live', lead, -k * .73);
    paths.forEach(function (p, i) {
      for (var k = 0; k < 2; k++) dots.push({ i: i, el: dot('live', p.d, -(k * 1.1 + i * .17), hex(i * 31 + k * 97 + 11)) });
    });

    var file = el('div', 'file', '<i><svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg></i><span></span><small>1,2 GB</small>');
    file.querySelector('span').textContent = I18n.t('demo.file');
    file.querySelector('small').textContent = I18n.number(1.2) + ' GB';
    inner.appendChild(file);

    var lock = el('span', 'lock', '<svg class="seal" viewBox="0 0 24 24"><path class="seal-bow" d="M8 11.5V8a4 4 0 0 1 8 0V11.5"/><rect class="seal-body" x="5" y="10.5" width="14" height="10" rx="3"/><path class="seal-mark" d="M12 14.4V16.6"/></svg>');
    lock.style.left = lockX + 'px';
    inner.appendChild(lock);

    var nodes = shown.map(function (d, i) {
      var node = el('div', 'node', '<i>' + d.icon + '</i><b></b><small></small>');
      node.children[1].textContent = label(d);
      node.style.top = paths[i].y + 'px';
      node.style.animationDelay = (.06 * i) + 's';
      inner.appendChild(node);
      return node;
    });
    if (!n) { var empty = el('p', 'demo-empty'); empty.textContent = I18n.t('demo.none'); inner.appendChild(empty); }
    parts = { inner: inner, lock: lock.firstChild, fills: fills, nodes: nodes, dots: dots };
    paint();
  }

  function seal(next) {
    var svg = parts.lock, done = next === 'done';
    svg.setAttribute('class', 'seal ' + next);
    var body = svg.querySelector('.seal-body');
    var box = done ? { x: 1.5, y: 1.5, width: 21, height: 21, rx: 10.5 } : { x: 5, y: 10.5, width: 14, height: 10, rx: 3 };
    Object.keys(box).forEach(function (k) { body.setAttribute(k, box[k]); });
    svg.querySelector('.seal-mark').setAttribute('d', done ? 'M7.4 12.4L10.6 15.6L16.8 8.9' : 'M12 14.4V16.6');
  }

  function paint() {
    var all = true;
    shown.forEach(function (d, i) {
      var p = Math.min(1, progress * d.speed), done = p >= 1;
      parts.fills[i].f.style.strokeDashoffset = String(1 - p);
      parts.fills[i].f.style.opacity = p > 0 ? '1' : '0';
      parts.fills[i].g.setAttribute('class', done ? 'done' : '');
      var node = parts.nodes[i];
      node.classList.toggle('done', done);
      node.lastChild.textContent = p > 0 ? (done ? '✓' : Math.floor(p * 100) + ' %') : '';
      parts.dots.forEach(function (x) { if (x.i === i) x.el.hidden = done; });
      if (!done) all = false;
    });
    var next = !shown.length || progress === 0 ? 'open' : all ? 'done' : 'closed';
    seal(next);
    parts.inner.classList.toggle('running', next === 'closed');
    if (next === 'done' && state !== 'done') {
      status.textContent = I18n.t('demo.status', { n: shown.length });
      button.textContent = I18n.t('demo.again');
    }
    state = next;
  }

  function send() {
    if (!shown.length) return;
    reset(); status.textContent = '';
    if (reduce.matches) { progress = 2; paint(); return; }
    var mine = run, began = performance.now();
    (function step(now) {
      if (mine !== run) return;
      progress = Math.max(.001, ((now || began) - began) / 2600);
      paint();
      if (state !== 'done') frame = requestAnimationFrame(step);
    })(began);
  }

  /* ---------- wiring ---------- */
  var names = function () { return { system: 'System', light: { de: 'Hell', en: 'Light', tr: 'Açık' }, dark: { de: 'Dunkel', en: 'Dark', tr: 'Koyu' } }; };
  function themeLabels() {
    var l = document.documentElement.lang, n = names();
    return { system: n.system, light: n.light[l] || n.light.en, dark: n.dark[l] || n.dark.en };
  }
  var select = document.querySelector('[data-lang]');
  select.addEventListener('change', function () { I18n.setLanguage(select.value); });
  I18n.onChange(function (code) {
    select.value = code;
    select.setAttribute('aria-label', { de: 'Sprache', en: 'Language', tr: 'Dil' }[code]);
    SiteTheme.relabel(themeLabels(), { de: 'Erscheinungsbild', en: 'Appearance', tr: 'Görünüm' }[code]);
    DownloadKit.refresh();
    buildChips(); reset(); draw();
  });
  SiteTheme.init({ title: 'Erscheinungsbild' });
  buildChips();
  draw();
  I18n.init();
  button.addEventListener('click', send);
  DownloadKit.init({ repo: REPO, t: I18n.t, lang: document.documentElement.lang });

  var width = fan.clientWidth;
  new ResizeObserver(function () { if (fan.clientWidth !== width) { width = fan.clientWidth; draw(); } }).observe(fan);
  if ('IntersectionObserver' in window) {
    var seen = new IntersectionObserver(function (e) {
      if (!e[0].isIntersecting) return;
      seen.disconnect();
      setTimeout(function () { if (progress === 0) send(); }, 900);
    }, { threshold: .7 });
    seen.observe(fan);
  }

  var header = document.querySelector('header');
  var stuck = function () { header.classList.toggle('stuck', scrollY > 8); };
  addEventListener('scroll', stuck, { passive: true }); stuck();

  var qr = document.querySelector('[data-qr]');
  if (window.qrcode) {
    var q = qrcode(0, 'M'); q.addData('https://emre1001.github.io/Giga-Share/#download'); q.make();
    qr.innerHTML = q.createSvgTag({ scalable: true, margin: 0 });
  } else qr.parentNode.hidden = true;
  Reveal.init();
})();
