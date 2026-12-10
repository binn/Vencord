# RewindCall

Replays the last 5 minutes of the call you are in. Tell the people you clip: recording without consent is illegal in many places, and nobody in the call is notified by the plugin.

- A rewind button sits in the title bar's left side, right after the back and forward arrows. It shows while you are in a call, and afterwards for as long as there is audio left to replay.
- Clicking it opens a small player that starts 20 seconds before the end (setting **startSecondsFromEnd**). Drag the slider to move through the 5 minutes.
- **Play** plays over the live call. **Play deafened** deafens you first and undeafens you when the rewind stops, ends or is closed. If you were already deafened, you stay deafened.
- **Clip last m:ss** saves from the slider's position to the end as a WAV file in `Documents\Discord Call Clips\` and shows it in Explorer, ready to drag into a chat. With the slider at the very end, it saves everything.

## What is in the audio

Your microphone (silent while you are muted in Discord) and everything your PC plays, mixed into one mono track. That means the call, but also games and music.

Nothing is written to disk until you save a clip. The audio lives in memory (about 29 MB) and is dropped when the next call starts or the plugin is turned off.

## Limits

- The player replays the moment you opened it. Close and reopen it to get newer audio.
- While a rewind plays, the buffer pauses, because it would otherwise record its own playback. What is said in the call during those seconds is not kept.
- The left side of the title bar is narrow on small windows.

## How it works

On joining a call, the mic and the system audio are opened in Discord's renderer (the same capture CallRecorder uses, in `src/userplugins/_callAudio.ts`) and fed to one audio node, which converts the samples to 16-bit and writes them into a ring buffer of 5 minutes. Opening the player copies the ring out in order and wraps it in a WAV header, which an ordinary `Audio` element can play and seek. Deafening goes through Discord's own deafen toggle.
