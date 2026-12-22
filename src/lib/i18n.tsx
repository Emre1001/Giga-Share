import { createContext, useContext, useMemo, type ReactNode } from "react";

// key: [English, Deutsch, Türkçe]. `{n|one|many}` picks the form that fits the number n.
const S = {
  // navigation
  mainNav: ["Main", "Hauptnavigation", "Ana gezinme"],
  send: ["Send", "Senden", "Gönder"],
  messages: ["Messages", "Nachrichten", "Mesajlar"],
  friends: ["Friends", "Freunde", "Arkadaşlar"],
  activity: ["Activity", "Aktivität", "Etkinlik"],
  settings: ["Settings", "Einstellungen", "Ayarlar"],
  close: ["Close", "Schließen", "Kapat"],
  back: ["Back", "Zurück", "Geri"],
  cancel: ["Cancel", "Abbrechen", "İptal"],
  save: ["Save", "Speichern", "Kaydet"],
  options: ["Options", "Optionen", "Seçenekler"],
  today: ["Today", "Heute", "Bugün"],
  yesterday: ["Yesterday", "Gestern", "Dün"],
  removeItem: ["Remove {name}", "{name} entfernen", "{name} öğesini kaldır"],

  // send
  chooseWhat: ["Choose what to send", "Auswählen, was gesendet wird", "Ne gönderileceğini seç"],
  whatToSend: ["What do you want to send?", "Was möchtest du senden?", "Ne göndermek istiyorsun?"],
  whoGetsIt: ["Who gets it?", "Wer soll es bekommen?", "Kime gönderilsin?"],
  dropHere: ["Drop it here or on a device", "Hier oder auf einem Gerät loslassen", "Buraya veya bir cihazın üzerine bırak"],
  dropHint: ["You can also drag files into the window.", "Du kannst Dateien auch ins Fenster ziehen.", "Dosyaları pencereye sürükleyebilirsin."],
  files: ["Files", "Dateien", "Dosyalar"],
  addFiles: ["More files", "Mehr Dateien", "Daha fazla dosya"],
  folder: ["Folder", "Ordner", "Klasör"],
  fileN: ["File {n}", "Datei {n}", "Dosya {n}"],
  discard: ["Discard", "Verwerfen", "Vazgeç"],
  moreN: ["+ {n} more", "+ {n} weitere", "+ {n} tane daha"],
  nearby: ["Nearby", "In der Nähe", "Yakında"],
  friendsAnywhere: ["Friends, anywhere", "Freunde, überall", "Arkadaşlar, her yerde"],
  allNearby: ["All your friends are nearby right now.", "Alle deine Freunde sind gerade in der Nähe.", "Tüm arkadaşların şu anda yakında."],
  noFriendsSend: ["Add friends to send them files over the internet, wherever they are.", "Füge Freunde hinzu, um ihnen Dateien übers Internet zu schicken, egal wo sie sind.", "Nerede olurlarsa olsunlar internet üzerinden dosya göndermek için arkadaş ekle."],
  sendTo: ["Send to {name}", "An {name} senden", "{name} için gönder"],
  sendFiles: ["Send files", "Dateien senden", "Dosya gönder"],
  encrypted: ["Encrypted", "Verschlüsselt", "Şifreli"],
  notEncrypted: ["Not encrypted", "Unverschlüsselt", "Şifresiz"],
  addAsFriend: ["Add as friend", "Als Freund hinzufügen", "Arkadaş olarak ekle"],
  addAsFriendName: ["Add {name} as friend", "{name} als Freund hinzufügen", "{name} cihazını arkadaş olarak ekle"],
  searchAgain: ["Search again", "Erneut suchen", "Tekrar ara"],
  lookingAround: ["Looking for devices", "Suche nach Geräten", "Cihazlar aranıyor"],
  lookingAroundSub: ["Open Giga-Share on the other device. Both have to be in the same Wi-Fi.", "Öffne Giga-Share auf dem anderen Gerät. Beide müssen im selben WLAN sein.", "Diğer cihazda Giga-Share'i aç. İkisi de aynı Wi-Fi'da olmalı."],
  nothingFound: ["No device found yet", "Noch kein Gerät gefunden", "Henüz cihaz bulunamadı"],
  nothingFoundSub: ["Guest and company networks often keep devices apart. Connect them directly, or enter the other device's address.", "Gast- und Firmennetze trennen Geräte oft voneinander. Verbinde sie direkt oder gib die Adresse des anderen Geräts ein.", "Misafir ve şirket ağları cihazları çoğu zaman ayırır. Doğrudan bağlan veya diğer cihazın adresini gir."],
  yourIp: ["This device:", "Dieses Gerät:", "Bu cihaz:"],
  lanPermission: ["Allow access to your local network", "Zugriff auf dein lokales Netzwerk erlauben", "Yerel ağına erişime izin ver"],
  lanPermissionSub: ["Android blocks nearby devices until you allow it.", "Android sperrt Geräte in der Nähe, bis du es erlaubst.", "İzin verene kadar Android yakındaki cihazları engeller."],
  lanBlocked: ["Your local network is blocked", "Dein lokales Netzwerk ist gesperrt", "Yerel ağın engelleniyor"],
  lanBlockedSub: ["A VPN or firewall stops the search. In your VPN, allow local network sharing.", "Ein VPN oder eine Firewall verhindert die Suche. Erlaube im VPN den Zugriff auf das lokale Netzwerk.", "Bir VPN veya güvenlik duvarı aramayı engelliyor. VPN'inde yerel ağ erişimine izin ver."],
  lanBlockedSubPhone: ["Android or a VPN stops the search. Allow nearby devices for Giga-Share, or local network access in your VPN.", "Android oder ein VPN verhindert die Suche. Erlaube Giga-Share den Zugriff auf Geräte in der Nähe oder im VPN das lokale Netzwerk.", "Android veya bir VPN aramayı engelliyor. Giga-Share için yakındaki cihazlara ya da VPN'inde yerel ağa izin ver."],
  lanOffline: ["No Wi-Fi or network cable", "Kein WLAN oder Netzwerkkabel", "Wi-Fi veya ağ kablosu yok"],
  lanOfflineSub: ["Connect to a Wi-Fi to find nearby devices.", "Verbinde dich mit einem WLAN, um Geräte in der Nähe zu finden.", "Yakındaki cihazları bulmak için bir Wi-Fi'a bağlan."],
  lanVpn: ["A VPN is on", "Ein VPN ist aktiv", "Bir VPN açık"],
  lanVpnSub: ["If no device shows up, allow local network sharing in the VPN or pause it.", "Wenn kein Gerät auftaucht, erlaube im VPN das lokale Netzwerk oder pausiere es.", "Cihaz görünmüyorsa VPN'de yerel ağa izin ver veya duraklat."],
  allow: ["Allow", "Erlauben", "İzin ver"],
  allowed: ["Allowed", "Erlaubt", "İzin verildi"],

  // by address
  addByIp: ["Add by address", "Per Adresse hinzufügen", "Adresle ekle"],
  addByIpShort: ["For networks that keep devices apart", "Für Netzwerke, die Geräte voneinander trennen", "Cihazları ayıran ağlar için"],
  addByIpSub: ["Enter the address the other device shows on its Send page. It is contacted directly from then on.", "Gib die Adresse ein, die das andere Gerät auf der Seite „Senden“ zeigt. Es wird ab dann direkt angesprochen.", "Diğer cihazın Gönder sayfasında gösterdiği adresi gir. Bundan sonra doğrudan bağlanılır."],
  ipAddress: ["IP address", "IP-Adresse", "IP adresi"],
  connect: ["Connect", "Verbinden", "Bağlan"],

  // requests
  incoming: ["Incoming files", "Eingehende Dateien", "Gelen dosyalar"],
  wantsToSend: ["wants to send you {n} {n|file|files} ({size})", "möchte dir {n} {n|Datei|Dateien} senden ({size})", "sana {n} dosya göndermek istiyor ({size})"],
  wantsToSendFolder: ["wants to send you a folder", "möchte dir einen Ordner senden", "sana bir klasör göndermek istiyor"],
  emptyFolder: ["Empty folder", "Leerer Ordner", "Boş klasör"],
  notFriend: ["Not in your friends list", "Nicht in deiner Freundesliste", "Arkadaş listende değil"],
  moreRequests: ["{n} more {n|request|requests}", "{n} weitere {n|Anfrage|Anfragen}", "{n} istek daha"],
  decline: ["Decline", "Ablehnen", "Reddet"],
  accept: ["Accept", "Annehmen", "Kabul et"],
  acceptAdd: ["Accept and add", "Annehmen & hinzufügen", "Kabul et ve ekle"],
  friendRequest: ["Friend request", "Freundschaftsanfrage", "Arkadaşlık isteği"],
  friendRequestText: ["wants to connect with you, so you can send each other files and messages anywhere.", "möchte sich mit dir verbinden, damit ihr euch überall Dateien und Nachrichten schicken könnt.", "her yerden birbirinize dosya ve mesaj gönderebilmeniz için seninle bağlanmak istiyor."],

  // toasts
  friendAccepted: ["{name} accepted. You're connected.", "{name} hat angenommen. Ihr seid verbunden.", "{name} kabul etti. Bağlandınız."],
  friendUnreachable: ["{name} is offline. The request is delivered as soon as they are back.", "{name} ist gerade offline. Die Anfrage wird zugestellt, sobald das Gerät wieder da ist.", "{name} şu anda çevrimdışı. Tekrar bağlandığında istek iletilecek."],
  friendDeclined: ["{name} declined the request.", "{name} hat die Anfrage abgelehnt.", "{name} isteği reddetti."],
  friendDeclinedFiles: ["{name} declined the files.", "{name} hat die Dateien abgelehnt.", "{name} dosyaları reddetti."],
  senderCancelled: ["{name} cancelled the transfer.", "{name} hat die Übertragung abgebrochen.", "{name} aktarımı iptal etti."],
  requestSent: ["Request sent to {name}", "Anfrage an {name} gesendet", "{name} için istek gönderildi"],
  nowFriends: ["{name} is now your friend", "Du bist jetzt mit {name} befreundet", "{name} artık arkadaşın"],
  sentTo: ["{file} arrived at {name}", "{file} ist bei {name} angekommen", "{file}, {name} cihazına ulaştı"],
  receivedFrom: ["{file} received from {name}", "{file} von {name} empfangen", "{file} alındı, gönderen: {name}"],

  // activity
  transfers: ["Transfers", "Übertragungen", "Aktarımlar"],
  transfersN: ["{n} {n|transfer|transfers}", "{n} {n|Übertragung|Übertragungen}", "{n} aktarım"],
  openActivity: ["Show transfers", "Übertragungen anzeigen", "Aktarımları göster"],
  nothingYet: ["Nothing sent or received yet", "Noch nichts gesendet oder empfangen", "Henüz gönderilen veya alınan yok"],
  nothingYetSub: ["Running transfers and your history appear here.", "Laufende Übertragungen und dein Verlauf erscheinen hier.", "Süren aktarımlar ve geçmişin burada görünür."],
  history: ["History", "Verlauf", "Geçmiş"],
  clear: ["Clear", "Leeren", "Temizle"],
  downloads: ["Open downloads", "Downloads öffnen", "İndirilenleri aç"],
  removeEntry: ["Remove from history", "Aus dem Verlauf entfernen", "Geçmişten kaldır"],
  showMore: ["Show more", "Mehr anzeigen", "Daha fazla göster"],
  filesN: ["{n} {n|file|files}", "{n} {n|Datei|Dateien}", "{n} dosya"],
  fileOf: ["File {i} of {n}", "Datei {i} von {n}", "Dosya {i}/{n}"],
  toPeer: ["to {name}", "an {name}", "alıcı: {name}"],
  fromPeer: ["from {name}", "von {name}", "gönderen: {name}"],
  waitingAccept: ["Waiting for them to accept", "Wartet auf Annahme", "Onay bekleniyor"],
  connecting: ["Connecting", "Verbindet", "Bağlanıyor"],
  reconnecting: ["Connection lost, resuming", "Verbindung weg, wird fortgesetzt", "Bağlantı koptu, sürdürülüyor"],
  left: ["{time} left", "noch {time}", "{time} kaldı"],
  done: ["Done", "Fertig", "Tamamlandı"],
  failed: ["Failed", "Fehlgeschlagen", "Başarısız"],
  declined: ["Declined", "Abgelehnt", "Reddedildi"],
  cancelled: ["Cancelled", "Abgebrochen", "İptal edildi"],
  declinedByReceiver: ["The other side declined", "Von der Gegenseite abgelehnt", "Karşı taraf reddetti"],
  show: ["Show", "Zeigen", "Göster"],
  open: ["Open", "Öffnen", "Aç"],
  showInFolder: ["Show in folder", "Im Ordner zeigen", "Klasörde göster"],
  routeDirect: ["Direct", "Direkt", "Doğrudan"],
  routeRelay: ["Via relay", "Über Relay", "Aktarıcı üzerinden"],

  // messages
  newMessage: ["New message", "Neue Nachricht", "Yeni mesaj"],
  newMessageSub: ["Friends and nearby devices", "Freunde und Geräte in der Nähe", "Arkadaşlar ve yakındaki cihazlar"],
  nobodyToWrite: ["Nobody to write to yet. Add a friend first.", "Noch niemand zum Schreiben da. Füge zuerst Freunde hinzu.", "Henüz yazabileceğin kimse yok. Önce arkadaş ekle."],
  noMessages: ["No messages yet", "Noch keine Nachrichten", "Henüz mesaj yok"],
  noMessagesSub: ["Write to friends or nearby devices. Messages go straight to the other device, without a server.", "Schreib Freunden oder Geräten in der Nähe. Nachrichten gehen direkt zum anderen Gerät, ohne Server.", "Arkadaşlarına veya yakındaki cihazlara yaz. Mesajlar sunucu olmadan doğrudan diğer cihaza gider."],
  pickChat: ["Choose a conversation", "Wähle eine Unterhaltung", "Bir konuşma seç"],
  pickChatSub: ["Everything here is end-to-end encrypted.", "Hier ist alles Ende-zu-Ende-verschlüsselt.", "Buradaki her şey uçtan uca şifrelidir."],
  chatEncrypted: ["End-to-end encrypted", "Ende-zu-Ende-verschlüsselt", "Uçtan uca şifreli"],
  unknownDevice: ["Unknown device", "Unbekanntes Gerät", "Bilinmeyen cihaz"],
  you: ["You", "Du", "Sen"],
  writeMessage: ["Message", "Nachricht", "Mesaj"],
  cantWrite: ["Only friends and nearby devices", "Nur Freunde und Geräte in der Nähe", "Yalnızca arkadaşlar ve yakındaki cihazlar"],
  showOlder: ["Show older messages", "Ältere Nachrichten anzeigen", "Eski mesajları göster"],
  copy: ["Copy", "Kopieren", "Kopyala"],
  copied: ["Copied", "Kopiert", "Kopyalandı"],
  msgQueued: ["Sends when they are online", "Wird gesendet, sobald das Gerät online ist", "Çevrimiçi olunca gönderilir"],
  msgSent: ["Delivered", "Zugestellt", "İletildi"],
  msgRefused: ["Not accepted: you are not friends there", "Nicht angenommen: Ihr seid dort nicht befreundet", "Kabul edilmedi: orada arkadaş değilsiniz"],
  deleteChat: ["Delete conversation", "Unterhaltung löschen", "Konuşmayı sil"],
  deleteChatSub: ["All messages disappear from this device. This can't be undone.", "Alle Nachrichten verschwinden von diesem Gerät. Das lässt sich nicht rückgängig machen.", "Tüm mesajlar bu cihazdan silinir. Bu geri alınamaz."],
  deleteForever: ["Delete for good", "Endgültig löschen", "Kalıcı olarak sil"],

  // friends
  reachable: ["Reachable everywhere", "Überall erreichbar", "Her yerden ulaşılabilir"],
  reachableLan: ["Reachable in this network", "In diesem Netzwerk erreichbar", "Bu ağda ulaşılabilir"],
  offline: ["Offline", "Offline", "Çevrimdışı"],
  copyCode: ["Copy code", "Code kopieren", "Kodu kopyala"],
  showQr: ["Show QR code", "QR-Code zeigen", "QR kodu göster"],
  shareCode: ["Share code", "Code teilen", "Kodu paylaş"],
  shareText: ["Add me on Giga-Share: {code}", "Füg mich auf Giga-Share hinzu: {code}", "Giga-Share'de beni ekle: {code}"],
  addFriend: ["Add friend", "Freund hinzufügen", "Arkadaş ekle"],
  addFriendSub: ["They get a request. Once accepted, you can reach each other anywhere.", "Dein Gegenüber bekommt eine Anfrage. Nach dem Annehmen erreicht ihr euch überall.", "Karşı taraf bir istek alır. Kabul edince her yerden birbirinize ulaşırsınız."],
  nearbyToPair: ["{n} {n|device|devices} nearby to add", "{n} {n|Gerät|Geräte} in der Nähe zum Hinzufügen", "Yakında eklenebilecek {n} cihaz"],
  onlineOf: ["{a} of {b} online", "{a} von {b} online", "{b} kişiden {a} çevrimiçi"],
  searchFriends: ["Search friends", "Freunde suchen", "Arkadaş ara"],
  noFriends: ["No friends yet", "Noch keine Freunde", "Henüz arkadaş yok"],
  noFriendsHint: ["Add a nearby device or exchange codes. Then you can send files and messages around the world.", "Füge ein Gerät in der Nähe hinzu oder tauscht eure Codes. Dann sendet ihr euch Dateien und Nachrichten weltweit.", "Yakındaki bir cihazı ekle veya kodlarınızı paylaşın. Sonra dünyanın her yerine dosya ve mesaj gönderin."],
  requestPending: ["Request open", "Anfrage offen", "İstek bekliyor"],
  linkPending: ["Request open, not answered yet", "Anfrage offen, noch keine Antwort", "İstek bekliyor, henüz yanıt yok"],
  linkDeclined: ["Declined your request", "Hat deine Anfrage abgelehnt", "İsteğini reddetti"],
  askAgain: ["Ask again", "Nochmal fragen", "Tekrar sor"],
  onSameNetwork: ["In your network", "In deinem Netzwerk", "Senin ağında"],
  stOnline: ["Online", "Online", "Çevrimiçi"],
  stOffline: ["Offline", "Offline", "Çevrimdışı"],
  stChecking: ["Checking", "Wird geprüft", "Kontrol ediliyor"],
  message: ["Message", "Nachricht", "Mesaj"],
  messageTo: ["Write to {name}", "{name} schreiben", "{name} kişisine yaz"],
  rename: ["Rename", "Umbenennen", "Yeniden adlandır"],
  remove: ["Remove", "Entfernen", "Kaldır"],
  confirmRemove: ["Remove {name}?", "{name} entfernen?", "{name} kaldırılsın mı?"],
  confirmRemoveSub: ["You can add each other again any time.", "Ihr könnt euch jederzeit wieder hinzufügen.", "İstediğiniz zaman yeniden ekleyebilirsiniz."],
  tabNearby: ["Nearby", "Nähe", "Yakında"],
  tabQr: ["QR code", "QR-Code", "QR kod"],
  tabCode: ["Code", "Code", "Kod"],
  noNearby: ["No new devices nearby", "Keine neuen Geräte in der Nähe", "Yakında yeni cihaz yok"],
  noNearbyHint: ["Open Giga-Share on the other device, in the same Wi-Fi.", "Öffne Giga-Share auf dem anderen Gerät, im selben WLAN.", "Aynı Wi-Fi'daki diğer cihazda Giga-Share'i aç."],
  add: ["Add", "Hinzufügen", "Ekle"],
  scanHint: ["Let the other device scan this code.", "Lass das andere Gerät diesen Code scannen.", "Diğer cihaz bu kodu tarasın."],
  scanTheirs: ["Scan their code", "Anderen Code scannen", "Onların kodunu tara"],
  friendCode: ["Friend code", "Freundescode", "Arkadaş kodu"],
  paste: ["Paste", "Einfügen", "Yapıştır"],
  name: ["Name", "Name", "İsim"],
  nameOptional: ["Name (optional)", "Name (optional)", "İsim (isteğe bağlı)"],
  sendRequest: ["Send request", "Anfrage senden", "İstek gönder"],
  cameraUnavailable: ["Camera unavailable: {e}", "Kamera nicht verfügbar: {e}", "Kamera kullanılamıyor: {e}"],

  // direct link
  directLink: ["Direct link", "Direktverbindung", "Doğrudan bağlantı"],
  directTitle: ["Connect without a shared Wi-Fi", "Ohne gemeinsames WLAN verbinden", "Ortak Wi-Fi olmadan bağlan"],
  directSub: ["This computer opens its own Wi-Fi and the other device joins it. No router and no internet needed.", "Dieser Computer öffnet ein eigenes WLAN, dem das andere Gerät beitritt. Ohne Router und Internet.", "Bu bilgisayar kendi Wi-Fi'ını açar, diğer cihaz katılır. Modem ve internet gerekmez."],
  directSubPhone: ["A computer opens its own Wi-Fi and this phone joins it. No router and no internet needed.", "Ein Computer öffnet ein eigenes WLAN, dem dieses Handy beitritt. Ohne Router und Internet.", "Bir bilgisayar kendi Wi-Fi'ını açar, bu telefon katılır. Modem ve internet gerekmez."],
  directStep1: ["On the computer, open Giga-Share, choose Direct link and start it.", "Öffne am Computer Giga-Share, wähle Direktverbindung und starte sie.", "Bilgisayarda Giga-Share'i aç, Doğrudan bağlantı'yı seç ve başlat."],
  directStep2: ["Scan the QR code it shows with this phone's camera to join its Wi-Fi.", "Scanne den angezeigten QR-Code mit der Kamera dieses Handys, um dem WLAN beizutreten.", "Wi-Fi'a katılmak için gösterilen QR kodu bu telefonun kamerasıyla tara."],
  directStep3: ["The computer appears under Nearby. Send away.", "Der Computer erscheint unter „In der Nähe“. Dann kannst du senden.", "Bilgisayar Yakında bölümünde görünür. Artık gönderebilirsin."],
  directScan: ["Scan with the phone's camera to join. The computer leaves its normal Wi-Fi until you stop.", "Mit der Handy-Kamera scannen, um beizutreten. Der Computer verlässt sein normales WLAN, bis du es beendest.", "Katılmak için telefon kamerasıyla tara. Durdurana kadar bilgisayar normal Wi-Fi'ından ayrılır."],
  directStop: ["Stop", "Beenden", "Durdur"],
  directStart: ["Start direct link", "Direktverbindung starten", "Doğrudan bağlantıyı başlat"],

  // settings
  appearance: ["Appearance", "Darstellung", "Görünüm"],
  theme: ["Theme", "Design", "Tema"],
  themeLight: ["Light", "Hell", "Açık"],
  themeSystem: ["System", "System", "Sistem"],
  themeDark: ["Dark", "Dunkel", "Koyu"],
  animations: ["Animations", "Animationen", "Animasyonlar"],
  animationsSub: ["Motion and transitions in the app", "Bewegungen und Übergänge in der App", "Uygulamadaki hareketler ve geçişler"],
  animationsSystem: ["Your system is set to reduced motion, so they stay calm.", "Dein System ist auf weniger Bewegung gestellt, daher bleiben sie ruhig.", "Sistemin azaltılmış harekete ayarlı, bu yüzden sade kalırlar."],
  language: ["Language", "Sprache", "Dil"],
  languageSystem: ["System default", "Systemsprache", "Sistem dili"],
  chooseLanguage: ["Choose language", "Sprache wählen", "Dil seç"],
  thisDevice: ["This device", "Dieses Gerät", "Bu cihaz"],
  deviceName: ["Device name", "Gerätename", "Cihaz adı"],
  deviceNameSub: ["How others see you", "So sehen dich andere", "Diğerleri seni böyle görür"],
  downloadFolder: ["Download folder", "Download-Ordner", "İndirme klasörü"],
  chooseFolder: ["Choose folder", "Ordner wählen", "Klasör seç"],
  permissions: ["Permissions", "Berechtigungen", "İzinler"],
  permLan: ["Local network", "Lokales Netzwerk", "Yerel ağ"],
  permLanSub: ["Finds nearby devices and sends to them", "Findet Geräte in der Nähe und sendet an sie", "Yakındaki cihazları bulur ve onlara gönderir"],
  permNotify: ["Notifications", "Benachrichtigungen", "Bildirimler"],
  permNotifySub: ["Requests, messages and progress", "Anfragen, Nachrichten und Fortschritt", "İstekler, mesajlar ve ilerleme"],
  permBattery: ["Run without battery limits", "Ohne Akku-Beschränkung laufen", "Pil kısıtlaması olmadan çalış"],
  permBatterySub: ["Stays reachable while the phone lies idle", "Bleibt erreichbar, während das Handy unbenutzt liegt", "Telefon boştayken de ulaşılabilir kalır"],
  receiving: ["Receiving", "Empfangen", "Alma"],
  autoAcceptLan: ["Accept nearby files automatically", "Dateien aus der Nähe automatisch annehmen", "Yakındaki dosyaları otomatik kabul et"],
  autoAcceptLanSub: ["From every device in your network, without asking", "Von jedem Gerät in deinem Netzwerk, ohne Nachfrage", "Ağındaki her cihazdan, sormadan"],
  autoAcceptOnline: ["Accept files from friends automatically", "Dateien von Freunden automatisch annehmen", "Arkadaş dosyalarını otomatik kabul et"],
  autoAcceptOnlineSub: ["Over the internet, without asking", "Übers Internet, ohne Nachfrage", "İnternet üzerinden, sormadan"],
  background: ["Receive in the background", "Im Hintergrund empfangen", "Arka planda al"],
  backgroundSub: ["Files and messages arrive while the app is closed", "Dateien und Nachrichten kommen an, auch wenn die App geschlossen ist", "Uygulama kapalıyken de dosya ve mesajlar gelir"],
  security: ["Security", "Sicherheit", "Güvenlik"],
  friendsOnly: ["Friends only over the internet", "Übers Internet nur Freunde", "İnternetten yalnızca arkadaşlar"],
  friendsOnlySub: ["Others can only send you a friend request", "Andere können dir nur eine Freundschaftsanfrage schicken", "Diğerleri sana yalnızca arkadaşlık isteği gönderebilir"],
  encryptedOnly: ["Encrypted transfers only", "Nur verschlüsselte Übertragungen", "Yalnızca şifreli aktarımlar"],
  encryptedOnlySub: ["Refuses devices with a version older than 1.2", "Lehnt Geräte mit einer Version vor 1.2 ab", "1.2'den eski sürümlü cihazları reddeder"],
  network: ["Network", "Netzwerk", "Ağ"],
  tcpPort: ["Port", "Port", "Port"],
  tcpPortSub: ["For devices with older versions, normally 52526", "Für Geräte mit älteren Versionen, normalerweise 52526", "Eski sürümlü cihazlar için, normalde 52526"],
  limitLan: ["Speed limit nearby", "Tempolimit in der Nähe", "Yakında hız sınırı"],
  limitOnline: ["Speed limit online", "Tempolimit online", "Çevrimiçi hız sınırı"],
  limitSub: ["Mbit/s, 0 means unlimited", "Mbit/s, 0 heißt unbegrenzt", "Mbit/s, 0 sınırsız demektir"],
  system: ["System", "System", "Sistem"],
  autostart: ["Start with the computer", "Mit dem Computer starten", "Bilgisayarla başlat"],
  autostartSub: ["Starts quietly in the tray", "Startet unauffällig im Infobereich", "Sessizce tepside başlar"],
  tray: ["Keep running in the tray", "Im Infobereich weiterlaufen", "Tepside çalışmaya devam et"],
  traySub: ["Closing the window doesn't stop receiving", "Beim Schließen des Fensters wird weiter empfangen", "Pencere kapansa da almaya devam eder"],
  contextMenu: ["“Send with Giga-Share” in the file menu", "„Mit Giga-Share senden“ im Dateimenü", "Dosya menüsünde “Giga-Share ile gönder”"],
  contextMenuSub: ["Entry when right-clicking files", "Eintrag beim Rechtsklick auf Dateien", "Dosyalara sağ tıklayınca görünür"],

  // updates
  updates: ["Updates", "Updates", "Güncellemeler"],
  updateTitle: ["Update available", "Update verfügbar", "Güncelleme mevcut"],
  updateBody: ["Version {version} is ready to install. You're on {current}.", "Version {version} steht bereit. Du nutzt gerade {current}.", "{version} sürümü yüklenmeye hazır. Şu anki sürümün: {current}."],
  updateNotes: ["What's new", "Das ist neu", "Yenilikler"],
  updateInstall: ["Install", "Installieren", "Yükle"],
  updateLater: ["Later", "Später", "Daha sonra"],
  updateSkip: ["Skip this update", "Dieses Update überspringen", "Bu güncellemeyi atla"],
  updateDownloading: ["Downloading update…", "Update wird heruntergeladen…", "Güncelleme indiriliyor…"],
  updateInstalling: ["Installing update…", "Update wird installiert…", "Güncelleme yükleniyor…"],
  updateInstallingHint: ["The app restarts in a moment.", "Die App startet gleich neu.", "Uygulama birazdan yeniden başlayacak."],
  updateHandoffTitle: ["Download complete", "Download abgeschlossen", "İndirme tamamlandı"],
  updateHandoff: ["Confirm the installation in the next prompt.", "Bestätige die Installation im nächsten Fenster.", "Kurulumu bir sonraki ekranda onayla."],
  updateAndroidPermission: ["To install updates, allow installs from this app on the next screen.", "Erlaube auf dem nächsten Bildschirm Installationen aus dieser App, damit Updates installiert werden können.", "Güncellemeleri yükleyebilmek için sonraki ekranda bu uygulamadan yüklemeye izin ver."],
  updateError: ["Update failed", "Update fehlgeschlagen", "Güncelleme başarısız oldu"],
  updateErrorBody: ["Check your connection and try again.", "Prüfe deine Verbindung und versuche es erneut.", "Bağlantını kontrol edip tekrar dene."],
  updateRetry: ["Try again", "Erneut versuchen", "Tekrar dene"],
  updateCheck: ["Check now", "Jetzt suchen", "Şimdi denetle"],
  updateChecking: ["Checking…", "Suche läuft…", "Denetleniyor…"],
  updateUpToDate: ["You're up to date.", "Du bist auf dem neuesten Stand.", "Uygulama güncel."],
  updateCheckFailed: ["Couldn't check for updates.", "Die Suche nach Updates ist fehlgeschlagen.", "Güncellemeler denetlenemedi."],
  updateAuto: ["Check automatically", "Automatisch suchen", "Otomatik denetle"],
  updateAutoSub: ["Looks for new versions on GitHub", "Schaut auf GitHub nach neuen Versionen", "GitHub'da yeni sürümlere bakar"],
  updateManual: ["This install can't update itself. Download the new version from GitHub.", "Diese Installation kann sich nicht selbst aktualisieren. Lade die neue Version von GitHub.", "Bu kurulum kendini güncelleyemez. Yeni sürümü GitHub'dan indir."],
  updateOpenPage: ["Open download page", "Download-Seite öffnen", "İndirme sayfasını aç"],

  // errors from the backend
  errGone: ["The device went offline.", "Das Gerät ist offline gegangen.", "Cihaz çevrimdışı oldu."],
  errUnreachable: ["{x} is not reachable. Is Giga-Share open there?", "{x} ist nicht erreichbar. Ist Giga-Share dort geöffnet?", "{x} ulaşılamıyor. Giga-Share orada açık mı?"],
  errFriendsOnly: ["{x} only accepts friends. Send a friend request first.", "{x} nimmt nur Freunde an. Schick zuerst eine Freundschaftsanfrage.", "{x} yalnızca arkadaşları kabul ediyor. Önce arkadaşlık isteği gönder."],
  errStopped: ["{x} stopped the transfer.", "{x} hat die Übertragung gestoppt.", "{x} aktarımı durdurdu."],
  errOwnCode: ["That is your own code.", "Das ist dein eigener Code.", "Bu senin kendi kodun."],
  errAlready: ["Already in your friends list.", "Schon in deiner Freundesliste.", "Zaten arkadaş listende."],
  errCode: ["That is not a valid friend code.", "Das ist kein gültiger Freundescode.", "Bu geçerli bir arkadaş kodu değil."],
  errFileGone: ["The file is no longer there.", "Die Datei ist nicht mehr da.", "Dosya artık orada değil."],
  errEmpty: ["There is nothing to send in there.", "Darin ist nichts zum Senden.", "İçinde gönderilecek bir şey yok."],
  errFolderOld: ["The other device needs Giga-Share 1.2.1 to receive empty folders.", "Für leere Ordner braucht das andere Gerät Giga-Share 1.2.1.", "Boş klasörler için diğer cihazda Giga-Share 1.2.1 gerekir."],
  errFolderRead: ["This folder cannot be read. Pick it again.", "Dieser Ordner lässt sich nicht lesen. Wähle ihn noch einmal aus.", "Bu klasör okunamıyor. Yeniden seç."],
  errTooMany: ["Too many files at once. Send them in parts or as an archive.", "Zu viele Dateien auf einmal. Sende sie in Teilen oder als Archiv.", "Bir seferde çok fazla dosya. Parça parça veya arşiv olarak gönder."],
  errStarting: ["The secure connection is still starting. Try again in a moment.", "Die sichere Verbindung startet noch. Versuch es gleich nochmal.", "Güvenli bağlantı hâlâ başlatılıyor. Birazdan tekrar dene."],
  errSpaceThere: ["There is not enough free space on the other device.", "Auf dem anderen Gerät ist nicht genug Speicher frei.", "Diğer cihazda yeterli boş alan yok."],
  errSpaceHere: ["There is not enough free space for this transfer.", "Für diese Übertragung ist nicht genug Speicher frei.", "Bu aktarım için yeterli boş alan yok."],
  errChanged: ["{x} changed while it was being sent.", "{x} wurde während des Sendens geändert.", "{x} gönderilirken değişti."],
  errDamaged: ["{x} arrived damaged and was discarded. Send it again.", "{x} kam beschädigt an und wurde verworfen. Sende es noch einmal.", "{x} bozuk ulaştı ve silindi. Tekrar gönder."],
  errOldVersion: ["{x} runs an old version without encryption. Update it, or allow old versions in the settings.", "Auf {x} läuft eine alte Version ohne Verschlüsselung. Aktualisiere sie oder erlaube alte Versionen in den Einstellungen.", "{x} şifrelemesiz eski bir sürüm kullanıyor. Güncelle veya ayarlardan eski sürümlere izin ver."],
  errAddress: ["{x} is not an address in a local network.", "{x} ist keine Adresse in einem lokalen Netzwerk.", "{x} yerel ağda bir adres değil."],
  errName: ["The name can't be empty.", "Der Name darf nicht leer sein.", "İsim boş olamaz."],
  errPort: ["Choose a port from 1024 to 65535, except 52525.", "Wähle einen Port von 1024 bis 65535, außer 52525.", "52525 hariç 1024 ile 65535 arasında bir port seç."],
  errLongText: ["The message is too long.", "Die Nachricht ist zu lang.", "Mesaj çok uzun."],
  errHotspot: ["The Wi-Fi could not be started: {x}", "Das WLAN konnte nicht gestartet werden: {x}", "Wi-Fi başlatılamadı: {x}"],
} as const satisfies Record<string, readonly [string, string, string]>;

export type Key = keyof typeof S;
export type Lang = "en" | "de" | "tr";
export type LangSetting = Lang | "system";
const COL: Record<Lang, 0 | 1 | 2> = { en: 0, de: 1, tr: 2 };
export const LANG_NAMES: Record<Lang, string> = { en: "English", de: "Deutsch", tr: "Türkçe" };

/** First supported language from the OS/browser preference list, else English. */
export function systemLang(): Lang {
  for (const l of navigator.languages ?? [navigator.language]) {
    const code = l.slice(0, 2).toLowerCase();
    if (code in COL) return code as Lang;
  }
  return "en";
}
export const resolveLang = (s: LangSetting): Lang => (s === "system" ? systemLang() : s);

export type T = (key: Key, vars?: Record<string, string | number>) => string;

export function makeT(lang: Lang): T {
  return (key, vars) =>
    (S[key][COL[lang]] as string).replace(/\{(\w+)(?:\|([^|}]*)\|([^}]*))?\}/g, (raw, k: string, one?: string, many?: string) => {
      const v = vars?.[k];
      if (v === undefined) return raw;
      return one !== undefined ? (Number(v) === 1 ? one : many!) : String(v);
    });
}

/** Backend errors are English; the ones people actually meet are translated here. */
const ERRORS: [RegExp, Key][] = [
  [/^Device went offline/, "errGone"],
  [/^(.+) is not reachable/, "errUnreachable"],
  [/^(.+) only accepts friends/, "errFriendsOnly"],
  [/^(.+) stopped the transfer/, "errStopped"],
  [/^That is your own/, "errOwnCode"],
  [/^Already in your/, "errAlready"],
  [/^Invalid friend/, "errCode"],
  [/^The file is no longer/, "errFileGone"],
  [/^Nothing to send/, "errEmpty"],
  [/^Too many files/, "errTooMany"],
  [/^The other device needs/, "errFolderOld"],
  [/^Cannot read the folder/, "errFolderRead"],
  [/^The secure connection is still/, "errStarting"],
  [/^Not enough free space on the/, "errSpaceThere"],
  [/^Not enough free space for/, "errSpaceHere"],
  [/^(.+) changed while/, "errChanged"],
  [/^(.+) arrived damaged/, "errDamaged"],
  [/^(.+) runs an old version/, "errOldVersion"],
  [/^(.+) is not an address/, "errAddress"],
  [/^(?:Device name|Name) cannot be empty/, "errName"],
  [/^Port must be/, "errPort"],
  [/^Messages can have/, "errLongText"],
  [/^Mobile hotspot failed: (.+)/, "errHotspot"],
];
export function explain(t: T, error: string): string {
  for (const [re, key] of ERRORS) {
    const m = error.match(re);
    if (m) return t(key, { x: m[1] ?? "" });
  }
  return error;
}

const Ctx = createContext<{ t: T; lang: Lang }>({ t: makeT("en"), lang: "en" });
export function I18nProvider({ lang, children }: { lang: Lang; children: ReactNode }) {
  const value = useMemo(() => ({ t: makeT(lang), lang }), [lang]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export const useT = () => useContext(Ctx);
