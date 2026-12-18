# InstaUploader

Eine mobile App für Instagram-Posts aus einem Foto und einer gesprochenen Notiz. Die App nimmt ein Bild auf, transkribiert die Sprachnachricht, formuliert daraus einen kurzen deutschen Caption-Entwurf und veröffentlicht ihn nach deiner Freigabe über Metas offizielle Instagram API.

## Funktionsumfang

- Fotoaufnahme direkt in der App.
- Sprachaufnahme direkt in der App.
- Transkription und Zusammenfassung über das eigene Backend (OpenAI API).
- Caption wird nach der Sprachnotiz automatisch erzeugt und zusammen mit dem Foto veröffentlicht; der Text bleibt anschließend in der App sichtbar und bearbeitbar.
- Einmalige Geräte-Kopplung mit deinem Backend.
- Einmalige Instagram-Verknüpfung per Meta-/Instagram-OAuth; keine Instagram-Passwörter in der App.
- Automatisches Publishing von Bild und Caption direkt nach der Caption-Erstellung auf einem Instagram-Business- oder Creator-Konto.
- Access Tokens verschlüsselt auf dem Server; Gerätezugriff über einen widerrufbaren API-Token.
- GitHub Actions erzeugt bei jedem Push auf main ein GitHub Release mit APK, AAB und einem ZIP des nativen Xcode-Projekts.

## Architektur

- Mobile App: Expo SDK 58 / React Native 0.88 (Android und iOS).
- Backend: Node.js 22, Express und SQLite.
- Sprache: OpenAI Audio Transcriptions; Caption-Erstellung über ein Textmodell.
- Instagram: Instagram API mit Instagram Login und den Berechtigungen `instagram_business_basic` und `instagram_business_content_publish`.
- Medien: Fotos werden vom Backend unter einer öffentlichen HTTPS-URL bereitgestellt. Meta muss das Bild beim Publishing abrufen können.

## 1. Backend bereitstellen

Das Backend muss unter einer stabilen HTTPS-Adresse erreichbar sein. Ein VPS mit Docker und einem Reverse Proxy (zum Beispiel Caddy oder Nginx) eignet sich. Die Medien liegen im persistenten Verzeichnis `data/`; dieses Verzeichnis muss gesichert werden.

1. `server/.env.example` nach `server/.env` kopieren.
2. Alle Platzhalter setzen. Für die beiden zufälligen Secrets kannst du beispielsweise verwenden:
   - `openssl rand -hex 32` für `APP_ENCRYPTION_KEY`
   - `openssl rand -hex 24` für `APP_PAIRING_CODE`
3. `PUBLIC_BASE_URL` auf die öffentliche HTTPS-Adresse des Backends setzen.
4. Eine OpenAI API Key unter `OPENAI_API_KEY` hinterlegen.
5. Docker Compose starten: im Verzeichnis `server` `docker compose up -d --build` ausführen.
6. `https://DEINE-API-DOMAIN/health` muss `{"ok":true}` zurückgeben.

Beispiel für einen Reverse Proxy: Backend intern auf `127.0.0.1:3000` belassen und TLS am Reverse Proxy terminieren. Die öffentliche Adresse muss in `PUBLIC_BASE_URL` stehen. Keine Datenbank- oder Medienverzeichnisse öffentlich freigeben.

### Meta-/Instagram-App einrichten

1. Im Meta for Developers Dashboard eine App mit Instagram-Login einrichten.
2. Instagram API mit Instagram Login konfigurieren und die Redirect-URI exakt eintragen: `https://DEINE-API-DOMAIN/auth/instagram/callback`.
3. App-ID und App-Secret in `INSTAGRAM_APP_ID` und `INSTAGRAM_APP_SECRET` eintragen.
4. Das Instagram-Konto muss ein professionelles Konto (Business oder Creator) sein.
5. Die Berechtigungen `instagram_business_basic` und `instagram_business_content_publish` aktivieren.
6. Beim Testen dein eigenes Instagram-Konto als Testkonto hinzufügen. Für weitere Nutzerkonten sind je nach Meta-App-Modus und Zugriffsstufe App Review und Advanced Access erforderlich.

Nach dem Login wird das Token serverseitig gegen ein Long-Lived Token getauscht und verschlüsselt gespeichert. Der Server erneuert das Token bei Bedarf, solange Meta es noch erneuern lässt. Ein Meta-App-Review oder ein Instagram-Konto kann nicht automatisch durch diesen Quellcode eingerichtet werden.

## 2. App verwenden

Beim ersten Start:

1. Öffentliche Backend-URL eintragen, zum Beispiel `https://api.example.com`.
2. Den `APP_PAIRING_CODE` aus der Server-Konfiguration eingeben.
3. Das Gerät wird gekoppelt. Der daraus erzeugte Geräte-Token wird im iOS Keychain beziehungsweise Android Keystore gespeichert.
4. „Instagram verbinden“ antippen und die Meta-Freigabe einmalig bestätigen.

Danach ist der Ablauf: Foto aufnehmen → Sprachnachricht aufnehmen → Caption automatisch erzeugen → Foto und Caption automatisch auf Instagram veröffentlichen. Beim ersten Verbinden öffnet die App den Meta-/Instagram-Login; nach erfolgreicher Verknüpfung wird beim nächsten Start direkt die Kamera-/Aufnahmeoberfläche angezeigt.

## 3. Builds und Releases

Der Workflow `.github/workflows/release.yml` läuft automatisch bei jedem Push auf `main`; alternativ kann er unter GitHub → Actions manuell gestartet werden. Er baut parallel:

- `InstaUploader.apk` – Android-Installationsdatei.
- `InstaUploader.aab` – Android App Bundle.
- `InstaUploader-Xcode-Project.zip` – vollständiger nativer `ios/`-Ordner inklusive `.xcodeproj`, zum Öffnen in Xcode.

Nach erfolgreichen Builds erstellt der Workflow ein GitHub Release mit allen drei Dateien. Das Xcode-Projekt ist vorbereitet, aber nicht mit einem Apple Developer-Zertifikat signiert oder als App-Store-IPA archiviert. Der Android-Release-Build verwendet ohne eigene Upload-Key-Konfiguration die von Expo erzeugte Debug-Signatur und ist damit für interne Tests, nicht für einen Play-Store-Upload gedacht. Für einen Play-Store-Release muss eine eigene, dauerhaft gesicherte Upload-Key-Konfiguration ergänzt werden.

## Lokale Entwicklung

- Node.js 22.13 oder neuer.
- Für Android: Android Studio/SDK und JDK 21.
- Für iOS: macOS und Xcode 27.

Im Repository-Root `npm install`, danach `npx expo start`. Das Backend muss separat laufen. Die App fragt beim ersten Start nach Backend-URL und Pairing-Code.

Backend lokal: im Ordner `server` `npm install`, `.env` konfigurieren und `npm start` ausführen.

## Sicherheit und Datenschutz

- Keine Instagram-Zugangsdaten oder Instagram Access Tokens in der App.
- Instagram Tokens werden mit AES-256-GCM verschlüsselt in SQLite abgelegt.
- Geräte-Tokens werden serverseitig nur als SHA-256-Hash gespeichert und mobil in SecureStore abgelegt.
- Der Pairing-Code ist ein gemeinsames Geheimnis für die erste Geräte-Kopplung; nach der Kopplung wird er nicht mehr auf dem Gerät gespeichert.
- Audiodateien werden nur im Arbeitsspeicher verarbeitet und nicht dauerhaft auf dem Server abgelegt.
- Hochgeladene Fotos bleiben im Medienverzeichnis, da Instagram eine öffentlich erreichbare URL zum Abruf benötigt. Alte Medien sollten über eine geplante Aufbewahrungs-/Löschroutine entfernt werden.
- Nutze ausschließlich HTTPS und sichere regelmäßig das persistente Datenverzeichnis.
