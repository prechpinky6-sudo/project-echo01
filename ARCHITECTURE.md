# PROJECT ECHO — Architecture & Honest Status (Stage 1)

## What this is
A Progressive Web App (PWA) that renders a full-body 3D "holographic" digital human on a phone or computer screen, listens through the microphone, answers by voice, and lip-syncs. Installable on Android (Chrome → Install app). No build step and no paid service required. A small Node server (`server.js`, zero dependencies) is needed only for Secure Remote Control (see below) and for the optional server-side AI proxy.

## Running it
Mic, camera, service worker, encryption and biometrics only work on **https** or **http://localhost**.

- Local test: `cd echo && python3 -m http.server 8080`, open `http://localhost:8080` (Chrome).
- Phone: deploy the folder to any free static host (Cloudflare Pages, Netlify, GitHub Pages — all have free tiers), open the https URL on Android Chrome, menu → *Install app*.
- Three.js (and optionally pdf.js / JSZip) load from the jsDelivr CDN the first time and are cached by the service worker for offline use afterwards.

## Stack (all open source, all free)
| Layer | Technology | Cost |
|---|---|---|
| 3D | Three.js (WebGL2), GLTFLoader, OrbitControls | free |
| Hologram look | Custom shader patch (fresnel rim glow + scanlines) injected into the model's own materials; projector platform, light beam, particles | free |
| Speech output | Browser `speechSynthesis` (device voices) | free |
| Speech input | Browser `SpeechRecognition` (Chrome/Android) | free* |
| Lip sync | Text/phoneme-driven viseme timeline, resynced on word-boundary events; mic amplitude in Live mode | free |
| AI brain | (a) built-in offline brain (limited, never guesses); (b) any OpenAI-compatible endpoint you choose — e.g. local **Ollama** (free) | free / your choice |
| Documents | .txt .md .csv .json .pdf (pdf.js) .docx .pptx (JSZip, uses speaker notes) | free |
| Storage | localStorage + IndexedDB; AES-GCM encryption (key from your password via PBKDF2) | free |
| Auth | Password/PIN + WebAuthn platform authenticator (fingerprint/face/screen lock) | free |

\*Chrome's recognizer sends audio to Google's servers. This is a browser feature, not ours; a fully on-device alternative (Whisper.cpp/WASM) is a Stage 2 option.

## Screens
Home · Echo (hologram stage) · Conversation · Identity creation · Voice · Appearance · Documents/Presentation · Session history · Security · Owner dashboard (with live capability checks).

## Modes
- **AI Digital Presence** — AI replies. A permanent banner says "AI — not <owner> in person"; the first spoken line discloses it; the language-model system prompt forbids claiming to be the owner.
- **Live Human Presence** — Stage 1 mirrors the owner's real microphone onto the avatar's mouth, locally, and lets the owner type lines to be spoken. **Streaming the owner's voice/expressions to *another person's* device needs WebRTC + a signalling server — Stage 2.**

## Honest limitations in Stage 1
1. **Realism.** The built-in avatar is a stylised placeholder figure, *not* photorealistic. Photoreal skin/face comes from a high-quality **GLB** you upload (Ready Player Me, Avaturn, MetaHuman exports, Blender, etc.). Models with ARKit/Oculus viseme morph targets get true mouth shapes; others fall back to a jaw bone, or report that no lip-sync targets exist.
2. **Photo → 3D head.** The guided camera scan captures front/left/right photos on-device and samples your skin tone. Building a 3D face mesh from photos needs a reconstruction model (e.g. a GPU service or on-device ML) — Stage 2. For now, create your likeness with a GLB avatar tool and import it.
3. **Voice cloning.** Not possible with free in-browser tech. It's shown as unavailable. It will need a consent-gated provider (e.g. open-source XTTS/OpenVoice on a GPU server you host, or a paid API — I'll give you costs and ask for approval first).
4. **Lip sync accuracy.** Browser TTS exposes no audio stream, so sync is timing-estimated from text (very good for rhythm, not frame-exact). Real viseme sync needs a TTS engine that returns audio/phoneme timings (Piper/Kokoro WASM) — Stage 2.
5. **Facial-expression/body capture of the owner** (MediaPipe Face/Pose Landmarker) — Stage 2.
6. **Remote control** is now implemented (see *Secure remote control* below). Still not built: push/e-mail alerts to other devices, and streaming the owner's live voice/video to *other people's* screens (WebRTC, Stage 2).
7. **Biometrics** use the device's own WebAuthn check. A full cold restart after a password is set requires the password (biometric cannot derive the encryption key). There is no server verifying the credential.
8. **No audio is ever recorded or stored.** Only text transcripts, and only if History is on.
9. **Translation / research / analysis** need a real language model: connect Ollama or another endpoint. The offline brain says so rather than faking it.

## Stages
- **Stage 1 (this)**: hologram, GLB, voice in/out, lip sync, conversation, documents/presentations, security, history, dashboard, PWA.
- **Stage 2**: WebRTC live presence + relay, MediaPipe expression/body capture, on-device STT/TTS with real viseme timings, device-alert backend, photo→3D face pipeline.
- **Stage 3**: voice cloning with consent flow, native Android wrapper (Capacitor) if PWA limits bite, hardware hologram output.

## Privacy model
Everything stays in your browser. The only network calls are: CDN library downloads, Chrome's speech recognition, and the AI endpoint **you** configure. The API key (if any) is stored encrypted in your browser when a password is set — but a key in any browser app is only as private as that device; prefer a local Ollama (no key) or a proxy you control.


## Secure remote control (added in 1.1)
Files: `remote-relay.js` (relay, inside `server.js`), `remote-client.js` (reconnecting stream), `remote-display.js` (runs on the display), `remote.html` + `remote.js` (owner's phone). Full setup, costs and limits: **REMOTE-SETUP.md**.

- **Transport:** HTTPS. Relay → device: Server-Sent Events over a long-lived `fetch` (credentials in headers, never in URLs, auto-reconnect with back-off, `Last-Event-ID` resume, 20 s heartbeats, 50 s silence watchdog). Device → relay: HTTPS POST.
- **Pairing:** display (after owner password/biometric check) asks the relay for a 6-digit code (CSPRNG, 2 min, single use, replaced by any newer code). Phone claims it and receives its own 256-bit device token. Wrong guesses: 5 per 10 min per address and 15/min overall.
- **Commands** (start, stop, speak, interrupt, instruct, mode, present, slide controls) are validated by the relay, delivered to the display, and the phone only reports success after the **display acknowledges** it (otherwise it shows "display offline" / "did not respond").
- **Owner control on the display:** per-capability permissions, device list, remove one / remove all (owner-authenticated), instant revocation. Interrupt is always allowed. Phones can never switch on the microphone or camera, or read documents, memory or settings.
- **At rest:** the relay stores only SHA-256 hashes of secrets. The display's relay credentials are encrypted with your password when one is set.
