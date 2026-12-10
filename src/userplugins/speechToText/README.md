# SpeechToText

A mic button in Discord's chat bar. Click it, speak, then click again. The transcript lands in
your message box, ready to edit and send. Turn on **Send automatically** to skip the review.

## Setup
1. Get a key at https://openrouter.ai/keys and add some credit.
2. Go to **Vencord → Plugins → SpeechToText**, paste the key, and turn the plugin on.
3. A mic icon appears next to the other chat bar buttons. You can hide it under **Vencord → Settings → Chat bar buttons**.

## Settings
| setting | default | |
|---|---|---|
| API key | — | OpenRouter key |
| Model | `openai/whisper-1` | a **transcription model** (`openai/whisper-1`, `openai/whisper-large-v3`, `openai/gpt-4o-transcribe`, …; full list at `https://openrouter.ai/api/v1/audio/transcriptions/models`) or a **chat model that accepts audio** (`google/gemini-2.5-flash`, …) |
| Language | auto | a 2-letter code like `en`. Transcription models need the code; chat models also accept `English` |
| Send automatically | off | off = transcript goes in the message box for review |
| Max seconds | 120 | recording stops itself after this |
| Noise suppression / Echo cancellation | on | passed to Discord's recorder |
| Custom prompt | — | transcription models: a hint with names or jargon to spell right. Chat models: replaces the built-in instructions |

## How it works
- **Recording** uses Discord's own recorder (`discord_voice`), the same one the VoiceMessages plugin uses. Your Voice & Video input device applies. Desktop app only.
- **Conversion:** the recording (OGG/Opus) is decoded and turned into 16 kHz mono WAV, which every audio model accepts. That's about 32 KB per second.
- **Transcription:** the plugin's Node side checks OpenRouter's list of transcription models (cached for 6 hours). Transcription models get one `POST /audio/transcriptions` request; other models get a chat-completions request with the audio as `input_audio` and an instruction to transcribe it. The audio goes to OpenRouter and the model provider you choose. Nothing else is sent.
- **Channel switches:** if you change channels while it's transcribing, the text is saved as a draft in the channel you recorded in.

## Errors
Errors appear as a Vencord notification that stays until you dismiss it, and are kept in
**Vencord → Notification Log**, so long messages aren't cut off. Nothing is sent to Discord.
- **Bad key, no credit, rate limit, timeout:** OpenRouter's message, plus the model provider's
  own reason when OpenRouter passes one along.
- **"returned no text (does it accept audio input?)":** pick a model that accepts audio.
- **"Recording too short" / "No speech detected":** a short toast; nothing is inserted.

## Files
| file | |
|---|---|
| `index.tsx` | settings, the record → transcribe → deliver flow, the chat bar button |
| `wav.ts` | OGG/Opus → 16 kHz mono WAV, in the renderer with Web Audio |
| `native.ts` | main process: reads Discord's recording file, calls OpenRouter |
