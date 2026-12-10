# CallRecorder

Records the call you are in. Tell the people you record: recording without consent is illegal in many places, and nobody in the call is notified by the plugin.

- A record button in the title bar starts and stops it. You must be in a call. While recording, the button's centre is red and the tooltip shows the elapsed time.
- Recordings go to `Documents\Discord Call Recordings\`, one folder each.
- A soft double beep plays every 30 minutes as a reminder (setting **reminderMinutes**, 0 turns it off).
- Recording stops when you leave the call, or when the program in **stopWhenRunning** is running. The default is `MedalEncoder.exe`, Medal's recorder. Whether that process runs only while Medal records is unverified; clear the setting if recording refuses to start.

## What you get

| File | Content |
|---|---|
| `mic.webm` | Your microphone, silent while you are muted in Discord |
| `others.webm` | Everything your PC plays: the call, but also games and music |
| `timeline.jsonl` | Who started and stopped speaking, who joined and left, in milliseconds |
| `meta.json` | The call, the people, start and end time |

The other speakers share one file. Discord's voice engine does not expose each speaker's audio, so the timeline (from Discord's own speaking events) is what tells them apart. Formats are in [PLUGIN_DATA.md](../../../PLUGIN_DATA.md).

## How it works

The mic and the system audio are captured in Discord's renderer and encoded as Opus by two `MediaRecorder`s started together. Chunks go to the native part every five seconds and are appended to the files. The mic passes through a gain node that is set to zero while you are muted, so the two files stay in sync.
