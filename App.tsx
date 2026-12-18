import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Image,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { AudioModule, RecordingPresets, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from 'expo-audio';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as SecureStore from 'expo-secure-store';

type InstagramStatus = { connected: boolean; username?: string };
type ApiOptions = { method?: string; body?: BodyInit | null; headers?: Record<string, string> };

const COLORS = {
  background: '#0D1014',
  surface: '#171C22',
  surfaceAlt: '#202730',
  border: '#2A333E',
  text: '#F6F5F2',
  muted: '#9AA5B1',
  accent: '#FF765E',
  accentDark: '#3A211F',
  green: '#82D6A4',
  red: '#FF9388',
};

async function apiRequest<T>(baseUrl: string, token: string, path: string, options: ApiOptions = {}): Promise<T> {
  const response = await fetch(baseUrl + path, {
    method: options.method || 'GET',
    headers: {
      Authorization: 'Bearer ' + token,
      ...(options.headers || {}),
    },
    body: options.body,
  });
  const raw = await response.text();
  let payload: any = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { error: raw || 'Ungültige Serverantwort.' };
  }
  if (!response.ok) {
    throw new Error(payload.error || payload.message || 'Serverfehler (' + response.status + ').');
  }
  return payload as T;
}

function cleanBaseUrl(value: string): string {
  const result = value.trim().replace(/\/+$/, '');
  const parsed = new URL(result);
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    throw new Error('Bitte eine HTTPS-Adresse verwenden (lokal ist HTTP erlaubt).');
  }
  return result;
}

function PrimaryButton({
  title,
  onPress,
  disabled = false,
  loading = false,
  secondary = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.button,
        secondary ? styles.buttonSecondary : styles.buttonPrimary,
        (disabled || loading) && styles.buttonDisabled,
        pressed && !disabled && styles.buttonPressed,
      ]}
    >
      {loading ? <ActivityIndicator color={secondary ? COLORS.text : '#151515'} /> : <Text style={[styles.buttonText, secondary && styles.buttonTextSecondary]}>{title}</Text>}
    </Pressable>
  );
}

export default function App() {
  const cameraRef = useRef<CameraView>(null);
  const audioRecorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(audioRecorder);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  const [loadingConfig, setLoadingConfig] = useState(true);
  const [apiBaseUrl, setApiBaseUrl] = useState('');
  const [deviceToken, setDeviceToken] = useState('');
  const [serverUrlInput, setServerUrlInput] = useState('');
  const [pairingCode, setPairingCode] = useState('');
  const [editingConfig, setEditingConfig] = useState(false);

  const [photoUri, setPhotoUri] = useState<string | null>(null);
  const [audioUri, setAudioUri] = useState<string | null>(null);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [transcript, setTranscript] = useState('');
  const [caption, setCaption] = useState('');
  const [instagramStatus, setInstagramStatus] = useState<InstagramStatus>({ connected: false });
  const [cameraOpen, setCameraOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [publishedUrl, setPublishedUrl] = useState('');
  const autoConnectStarted = useRef(false);

  useEffect(() => {
    (async () => {
      try {
        const savedUrl = await SecureStore.getItemAsync('apiBaseUrl');
        const savedToken = await SecureStore.getItemAsync('deviceToken');
        if (savedUrl) {
          setApiBaseUrl(savedUrl);
          setServerUrlInput(savedUrl);
        }
        if (savedToken) setDeviceToken(savedToken);
      } catch {
        setError('Die gespeicherten App-Einstellungen konnten nicht gelesen werden.');
      } finally {
        setLoadingConfig(false);
      }
    })();
  }, []);

  const refreshInstagramStatus = useCallback(async () => {
    if (!apiBaseUrl || !deviceToken) return;
    try {
      const status = await apiRequest<InstagramStatus>(apiBaseUrl, deviceToken, '/api/instagram/status');
      setInstagramStatus(status);
    } catch {
      setInstagramStatus({ connected: false });
    }
  }, [apiBaseUrl, deviceToken]);

  useEffect(() => {
    if (!apiBaseUrl || !deviceToken || loadingConfig || autoConnectStarted.current) return;
    autoConnectStarted.current = true;
    (async () => {
      try {
        const status = await apiRequest<InstagramStatus>(apiBaseUrl, deviceToken, '/api/instagram/status');
        setInstagramStatus(status);
        if (!status.connected) {
          setNotice('Bitte verbinde einmalig dein Instagram-Creator- oder Business-Konto bei Meta …');
          const result = await apiRequest<{ authorizationUrl: string }>(apiBaseUrl, deviceToken, '/api/instagram/connect', { method: 'POST' });
          await Linking.openURL(result.authorizationUrl);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Instagram-Status konnte nicht geladen werden.');
      }
    })();
  }, [apiBaseUrl, deviceToken, loadingConfig]);

  useEffect(() => {
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshInstagramStatus();
    });
    const linkSub = Linking.addEventListener('url', () => {
      setNotice('Instagram-Verknüpfung wurde zurückgemeldet.');
      refreshInstagramStatus();
    });
    return () => {
      appStateSub.remove();
      linkSub.remove();
    };
  }, [refreshInstagramStatus]);

  const pairDevice = async () => {
    setError('');
    setNotice('');
    setWorking(true);
    try {
      const base = cleanBaseUrl(serverUrlInput);
      if (pairingCode.trim().length < 16) {
        throw new Error('Der Pairing-Code muss mindestens 16 Zeichen lang sein.');
      }
      const response = await fetch(base + '/api/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode: pairingCode.trim(), deviceName: Platform.OS + ' InstaUploader' }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Gerät konnte nicht gekoppelt werden.');
      await SecureStore.setItemAsync('apiBaseUrl', base);
      await SecureStore.setItemAsync('deviceToken', payload.deviceToken);
      setApiBaseUrl(base);
      setDeviceToken(payload.deviceToken);
      setPairingCode('');
      setEditingConfig(false);
      setNotice('Dieses Gerät ist sicher mit deinem Backend gekoppelt.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Verbindung fehlgeschlagen.');
    } finally {
      setWorking(false);
    }
  };

  const takePhoto = async () => {
    setError('');
    if (!cameraPermission?.granted) {
      const result = await requestCameraPermission();
      if (!result.granted) {
        setError('Ohne Kamerafreigabe kann kein Foto aufgenommen werden.');
        return;
      }
      setCameraOpen(true);
      return;
    }
    setCameraOpen(true);
  };

  const capturePhoto = async () => {
    try {
      const picture = await cameraRef.current?.takePictureAsync({ quality: 0.92, exif: false });
      if (!picture?.uri) throw new Error('Die Kamera hat kein Bild zurückgegeben.');
      setPhotoUri(picture.uri);
      setMediaUrl(null);
      setCaption('');
      setTranscript('');
      setPublishedUrl('');
      setCameraOpen(false);
      setNotice('Foto aufgenommen. Jetzt deine Notiz sprechen.');
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Foto konnte nicht aufgenommen werden.');
    }
  };

  const startRecording = async () => {
    setError('');
    setNotice('');
    try {
      const permission = await AudioModule.requestRecordingPermissionsAsync();
      if (!permission.granted) {
        throw new Error('Ohne Mikrofonfreigabe kann keine Sprachnachricht aufgenommen werden.');
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await audioRecorder.prepareToRecordAsync();
      audioRecorder.record();
      setAudioUri(null);
      setTranscript('');
      setCaption('');
      setMediaUrl(null);
      setPublishedUrl('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Aufnahme konnte nicht gestartet werden.');
    }
  };

  const stopRecording = async () => {
    try {
      await audioRecorder.stop();
      if (!audioRecorder.uri) throw new Error('Die Audioaufnahme ist leer.');
      setAudioUri(audioRecorder.uri);
      setNotice('Sprachnachricht gespeichert. Du kannst jetzt deinen Entwurf erstellen.');
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Aufnahme konnte nicht beendet werden.');
    }
  };

  const createDraft = async () => {
    if (!photoUri || !audioUri || !apiBaseUrl || !deviceToken) return;
    if (!instagramStatus.connected) {
      setError('Bitte verbinde zuerst dein Instagram-Creator- oder Business-Konto.');
      return;
    }
    setWorking(true);
    setError('');
    setNotice('Foto wird hochgeladen und Sprachnachricht wird zusammengefasst …');
    try {
      let uploadedMediaUrl = mediaUrl;
      if (!uploadedMediaUrl) {
        const photoForm = new FormData();
        photoForm.append('photo', {
          uri: photoUri,
          name: 'instauploader-photo.jpg',
          type: 'image/jpeg',
        } as any);
        const uploaded = await apiRequest<{ mediaUrl: string }>(apiBaseUrl, deviceToken, '/api/media', {
          method: 'POST',
          body: photoForm,
        });
        uploadedMediaUrl = uploaded.mediaUrl;
        setMediaUrl(uploadedMediaUrl);
      }

      const audioForm = new FormData();
      audioForm.append('audio', {
        uri: audioUri,
        name: 'voice-note.m4a',
        type: 'audio/mp4',
      } as any);
      const generated = await apiRequest<{ transcript: string; caption: string }>(apiBaseUrl, deviceToken, '/api/caption', {
        method: 'POST',
        body: audioForm,
      });
      setTranscript(generated.transcript);
      setCaption(generated.caption);
      setPublishedUrl('');
      setNotice('Caption erstellt. Dein Foto wird jetzt automatisch auf Instagram veröffentlicht …');
      const published = await apiRequest<{ id: string; permalink?: string }>(apiBaseUrl, deviceToken, '/api/instagram/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediaUrl: uploadedMediaUrl, caption: generated.caption.trim() }),
      });
      setPublishedUrl(published.permalink || '');
      setNotice('Beitrag erfolgreich und automatisch auf Instagram veröffentlicht.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Der Entwurf konnte nicht erstellt werden.');
      setNotice('');
    } finally {
      setWorking(false);
    }
  };

  const connectInstagram = async () => {
    setWorking(true);
    setError('');
    try {
      const result = await apiRequest<{ authorizationUrl: string }>(apiBaseUrl, deviceToken, '/api/instagram/connect', { method: 'POST' });
      await Linking.openURL(result.authorizationUrl);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Instagram-Verknüpfung konnte nicht gestartet werden.');
    } finally {
      setWorking(false);
    }
  };

  const publishPost = async () => {
    if (!mediaUrl || !caption.trim()) return;
    setWorking(true);
    setError('');
    setNotice('Instagram veröffentlicht deinen Beitrag …');
    try {
      const result = await apiRequest<{ id: string; permalink?: string }>(apiBaseUrl, deviceToken, '/api/instagram/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediaUrl, caption: caption.trim() }),
      });
      setPublishedUrl(result.permalink || '');
      setNotice('Beitrag erfolgreich auf Instagram veröffentlicht.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Der Beitrag konnte nicht veröffentlicht werden.');
      setNotice('');
    } finally {
      setWorking(false);
    }
  };

  if (loadingConfig) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={COLORS.accent} size="large" />
        <Text style={styles.mutedText}>InstaUploader startet …</Text>
      </View>
    );
  }

  if (!deviceToken || !apiBaseUrl || editingConfig) {
    return (
      <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <StatusBar barStyle="light-content" />
        <ScrollView contentContainerStyle={styles.setupContent} keyboardShouldPersistTaps="handled">
          <Text style={styles.eyebrow}>DEIN MOMENT. DEIN POST.</Text>
          <Text style={styles.heroTitle}>Insta<Text style={styles.accentText}>Uploader</Text></Text>
          <Text style={styles.bodyText}>Verbinde die App einmalig mit deinem eigenen Backend. Deine Instagram-Zugangsdaten bleiben bei Meta – die App erhält nur eine sichere Verbindung zu deinem Server.</Text>

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Backend verbinden</Text>
            <Text style={styles.fieldLabel}>HTTPS-Adresse deiner API</Text>
            <TextInput
              value={serverUrlInput}
              onChangeText={setServerUrlInput}
              placeholder="https://api.deine-domain.de"
              placeholderTextColor="#737E8A"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={styles.input}
            />
            <Text style={styles.fieldLabel}>Einmaliger Pairing-Code</Text>
            <TextInput
              value={pairingCode}
              onChangeText={setPairingCode}
              placeholder="Code aus deiner Server-Konfiguration"
              placeholderTextColor="#737E8A"
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              style={styles.input}
            />
            <PrimaryButton title="Gerät sicher koppeln" onPress={pairDevice} loading={working} />
            <Text style={styles.helperText}>Der Code wird nur für die Kopplung verwendet. Danach speichert die App einen eigenen Geräte-Token verschlüsselt im Gerätespeicher.</Text>
            {deviceToken ? <PrimaryButton title="Zurück" onPress={() => setEditingConfig(false)} secondary /> : null}
          </View>
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          <Text style={styles.footerText}>Du benötigst ein laufendes InstaUploader-Backend. Die Einrichtung ist in der README beschrieben.</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    );
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <StatusBar barStyle="light-content" />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>DEIN MOMENT. DEIN POST.</Text>
            <Text style={styles.heroTitle}>Insta<Text style={styles.accentText}>Uploader</Text></Text>
          </View>
          <Pressable onPress={() => setEditingConfig(true)} style={styles.settingsButton}>
            <Text style={styles.settingsButtonText}>Einstellungen</Text>
          </Pressable>
        </View>

        <View style={styles.accountCard}>
          <View style={styles.accountCopy}>
            <Text style={styles.cardEyebrow}>INSTAGRAM-KONTO</Text>
            <Text style={styles.accountTitle}>{instagramStatus.connected ? '@' + (instagramStatus.username || 'verbunden') : 'Noch nicht verknüpft'}</Text>
            <Text style={styles.helperText}>{instagramStatus.connected ? 'Dein Beitrag wird auf diesem Konto veröffentlicht.' : 'Verbinde dein Business- oder Creator-Konto einmalig.'}</Text>
          </View>
          <View style={[styles.statusDot, instagramStatus.connected && styles.statusDotOn]} />
          {!instagramStatus.connected ? (
            <PrimaryButton title="Instagram verbinden" onPress={connectInstagram} loading={working} />
          ) : (
            <Text style={styles.connectedLabel}>VERBUNDEN</Text>
          )}
        </View>

        <View style={styles.stepHeader}>
          <Text style={styles.stepNumber}>01</Text>
          <View style={styles.stepCopy}>
            <Text style={styles.sectionTitle}>Das Foto</Text>
            <Text style={styles.helperText}>Halte fest, was du teilen möchtest.</Text>
          </View>
        </View>

        <View style={styles.mediaCard}>
          {photoUri ? (
            <Image source={{ uri: photoUri }} style={styles.photoPreview} resizeMode="cover" />
          ) : cameraOpen && cameraPermission?.granted ? (
            <View style={styles.cameraFrame}>
              <CameraView ref={cameraRef} style={styles.camera} facing="back" />
              <PrimaryButton title="Foto aufnehmen" onPress={capturePhoto} />
            </View>
          ) : (
            <View style={styles.photoPlaceholder}>
              <Text style={styles.placeholderIcon}>◉</Text>
              <Text style={styles.placeholderTitle}>Dein Bild beginnt hier</Text>
              <Text style={styles.helperText}>Nutze die Kamera deines Smartphones.</Text>
            </View>
          )}
          <View style={styles.mediaActions}>
            <PrimaryButton title={photoUri ? 'Foto neu aufnehmen' : 'Kamera öffnen'} onPress={takePhoto} secondary />
            {photoUri ? <Text style={styles.inlineSuccess}>FOTO BEREIT</Text> : null}
          </View>
        </View>

        <View style={styles.stepHeader}>
          <Text style={styles.stepNumber}>02</Text>
          <View style={styles.stepCopy}>
            <Text style={styles.sectionTitle}>Deine Sprachnotiz</Text>
            <Text style={styles.helperText}>Erzähl kurz, was auf dem Foto zu sehen ist oder was dir wichtig ist.</Text>
          </View>
        </View>

        <View style={styles.voiceCard}>
          <View style={styles.voiceIcon}>
            <Text style={styles.voiceIconText}>{recorderState.isRecording ? '●' : '♫'}</Text>
          </View>
          <View style={styles.voiceCopy}>
            <Text style={styles.voiceTitle}>{recorderState.isRecording ? 'Ich höre zu …' : audioUri ? 'Sprachnachricht aufgenommen' : 'Sag es einfach frei heraus.'}</Text>
            <Text style={styles.helperText}>{recorderState.isRecording ? 'Tippe auf Stop, wenn du fertig bist.' : audioUri ? 'Deine Aufnahme ist bereit zur Zusammenfassung.' : 'Eine kurze Nachricht reicht.'}</Text>
          </View>
          <View style={styles.recordButtonWrap}>
            <Pressable
              onPress={recorderState.isRecording ? stopRecording : startRecording}
              style={[styles.recordButton, recorderState.isRecording && styles.recordButtonActive]}
              accessibilityRole="button"
              accessibilityLabel={recorderState.isRecording ? 'Aufnahme stoppen' : 'Aufnahme starten'}
            >
              <Text style={styles.recordButtonText}>{recorderState.isRecording ? '■' : '●'}</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.stepHeader}>
          <Text style={styles.stepNumber}>03</Text>
          <View style={styles.stepCopy}>
            <Text style={styles.sectionTitle}>Dein Instagram-Post</Text>
            <Text style={styles.helperText}>Die KI fasst deine Nachricht zusammen. Du behältst die Kontrolle über den finalen Text.</Text>
          </View>
        </View>

        <PrimaryButton
          title="Caption aus Sprachnotiz erstellen"
          onPress={createDraft}
          disabled={!photoUri || !audioUri}
          loading={working}
        />

        {transcript ? (
          <View style={styles.transcriptCard}>
            <Text style={styles.cardEyebrow}>TRANSKRIPTION</Text>
            <Text style={styles.transcriptText}>{transcript}</Text>
          </View>
        ) : null}

        {caption ? (
          <View style={styles.captionCard}>
            <View style={styles.captionHeader}>
              <Text style={styles.cardEyebrow}>DEIN POST-TEXT</Text>
              <Text style={styles.editLabel}>BEARBEITBAR</Text>
            </View>
            <TextInput
              value={caption}
              onChangeText={setCaption}
              multiline
              textAlignVertical="top"
              maxLength={2200}
              style={styles.captionInput}
              placeholder="Deine Caption erscheint hier …"
              placeholderTextColor="#737E8A"
            />
            <Text style={styles.helperText}>{caption.length}/2.200 Zeichen</Text>
            <PrimaryButton
              title={publishedUrl ? 'Erneut veröffentlichen' : 'Jetzt auf Instagram veröffentlichen'}
              onPress={publishPost}
              disabled={!instagramStatus.connected || !mediaUrl || !caption.trim()}
              loading={working}
            />
            {!instagramStatus.connected ? <Text style={styles.helperText}>Verbinde zuerst dein Instagram-Konto.</Text> : null}
            {publishedUrl ? (
              <Pressable onPress={() => Linking.openURL(publishedUrl)}>
                <Text style={styles.postLink}>Veröffentlicht – Beitrag auf Instagram öffnen ↗</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {notice ? <Text style={styles.noticeText}>{notice}</Text> : null}
        {error ? <Text style={styles.errorText}>{error}</Text> : null}

        <View style={styles.footer}>
          <Text style={styles.footerText}>Dein Foto bleibt auf deinem Server, bis du es löschst. Deine Instagram-Tokens werden nicht auf dem Smartphone gespeichert.</Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.background, gap: 14 },
  content: { paddingHorizontal: 20, paddingTop: 22, paddingBottom: 52, gap: 18 },
  setupContent: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 22, paddingVertical: 38, gap: 18 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 2 },
  eyebrow: { color: COLORS.accent, fontSize: 10, fontWeight: '800', letterSpacing: 2.2, marginBottom: 7 },
  heroTitle: { color: COLORS.text, fontSize: 31, fontWeight: '800', letterSpacing: -1.2 },
  accentText: { color: COLORS.accent },
  bodyText: { color: COLORS.muted, fontSize: 15, lineHeight: 23 },
  sectionTitle: { color: COLORS.text, fontSize: 19, fontWeight: '700' },
  helperText: { color: COLORS.muted, fontSize: 12, lineHeight: 18 },
  mutedText: { color: COLORS.muted, fontSize: 14 },
  settingsButton: { backgroundColor: COLORS.surfaceAlt, borderColor: COLORS.border, borderWidth: 1, borderRadius: 18, paddingHorizontal: 12, paddingVertical: 9 },
  settingsButtonText: { color: COLORS.text, fontWeight: '600', fontSize: 11 },
  accountCard: { backgroundColor: COLORS.surface, borderRadius: 19, padding: 16, borderWidth: 1, borderColor: COLORS.border, gap: 9 },
  accountCopy: { flex: 1, gap: 5 },
  cardEyebrow: { color: COLORS.muted, fontSize: 10, fontWeight: '800', letterSpacing: 1.5 },
  accountTitle: { color: COLORS.text, fontSize: 18, fontWeight: '700' },
  statusDot: { position: 'absolute', right: 17, top: 17, width: 8, height: 8, borderRadius: 4, backgroundColor: COLORS.accent },
  statusDotOn: { backgroundColor: COLORS.green },
  connectedLabel: { color: COLORS.green, fontSize: 10, fontWeight: '800', letterSpacing: 1.4 },
  stepHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 5 },
  stepNumber: { color: COLORS.accent, fontWeight: '800', fontSize: 13, width: 27 },
  stepCopy: { flex: 1, gap: 3 },
  mediaCard: { backgroundColor: COLORS.surface, borderRadius: 20, padding: 10, borderWidth: 1, borderColor: COLORS.border, gap: 10 },
  photoPreview: { width: '100%', height: 285, borderRadius: 13, backgroundColor: COLORS.surfaceAlt },
  cameraFrame: { gap: 10 },
  camera: { height: 300, borderRadius: 13, overflow: 'hidden' },
  photoPlaceholder: { height: 230, borderRadius: 13, backgroundColor: COLORS.surfaceAlt, alignItems: 'center', justifyContent: 'center', gap: 9 },
  placeholderIcon: { color: COLORS.accent, fontSize: 35, fontWeight: '300' },
  placeholderTitle: { color: COLORS.text, fontWeight: '700', fontSize: 15 },
  mediaActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  inlineSuccess: { color: COLORS.green, fontSize: 9, fontWeight: '800', letterSpacing: 1 },
  voiceCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.surface, borderRadius: 18, borderWidth: 1, borderColor: COLORS.border, padding: 14, gap: 12 },
  voiceIcon: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.accentDark },
  voiceIconText: { color: COLORS.accent, fontSize: 20, fontWeight: '700' },
  voiceCopy: { flex: 1, gap: 4 },
  voiceTitle: { color: COLORS.text, fontWeight: '700', fontSize: 14 },
  recordButtonWrap: { alignItems: 'center', justifyContent: 'center' },
  recordButton: { width: 42, height: 42, borderRadius: 21, backgroundColor: COLORS.accent, alignItems: 'center', justifyContent: 'center' },
  recordButtonActive: { backgroundColor: '#B83F35' },
  recordButtonText: { color: '#171717', fontSize: 17, fontWeight: '900' },
  button: { minHeight: 47, borderRadius: 14, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', flexGrow: 1 },
  buttonPrimary: { backgroundColor: COLORS.accent },
  buttonSecondary: { backgroundColor: COLORS.surfaceAlt, borderWidth: 1, borderColor: COLORS.border },
  buttonDisabled: { opacity: 0.42 },
  buttonPressed: { opacity: 0.82 },
  buttonText: { color: '#1C1716', fontSize: 13, fontWeight: '800', textAlign: 'center' },
  buttonTextSecondary: { color: COLORS.text },
  transcriptCard: { backgroundColor: COLORS.surface, borderRadius: 16, padding: 15, borderWidth: 1, borderColor: COLORS.border, gap: 9 },
  transcriptText: { color: COLORS.muted, fontSize: 13, lineHeight: 20 },
  captionCard: { backgroundColor: COLORS.surface, borderRadius: 18, padding: 15, borderWidth: 1, borderColor: COLORS.border, gap: 11 },
  captionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  editLabel: { color: COLORS.green, fontSize: 9, fontWeight: '800', letterSpacing: 1 },
  captionInput: { minHeight: 145, color: COLORS.text, backgroundColor: COLORS.surfaceAlt, borderRadius: 12, padding: 13, fontSize: 14, lineHeight: 21 },
  postLink: { color: COLORS.green, fontWeight: '700', fontSize: 13, paddingTop: 4 },
  noticeText: { color: COLORS.green, fontSize: 12, lineHeight: 18 },
  errorText: { color: COLORS.red, fontSize: 12, lineHeight: 18 },
  card: { backgroundColor: COLORS.surface, borderRadius: 20, padding: 18, borderWidth: 1, borderColor: COLORS.border, gap: 12 },
  fieldLabel: { color: COLORS.text, fontSize: 12, fontWeight: '700', marginTop: 3 },
  input: { height: 49, borderRadius: 12, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surfaceAlt, color: COLORS.text, paddingHorizontal: 13, fontSize: 14 },
  footer: { borderTopWidth: 1, borderTopColor: COLORS.border, paddingTop: 16, marginTop: 4 },
  footerText: { color: '#75808B', fontSize: 10, lineHeight: 16, textAlign: 'center' },
});
