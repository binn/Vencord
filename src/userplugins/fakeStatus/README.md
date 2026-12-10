# FakeStatus

Shows other people a different status from your real one. By default you are on Do Not Disturb (so Discord silences your notifications) while everyone else sees Idle.

## Settings

- **Fake it only while your real status is**: default Do Not Disturb.
- **Status everyone else sees**: default Idle.

## How it works

Your client keeps your real status, so everything local behaves as before. Two patches in Discord's gateway socket swap only the status sent to Discord's servers: `presenceUpdate()` for every status change, and the presence sent with IDENTIFY when connecting. Changing a setting resends your presence at once.
