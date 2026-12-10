# FakeBlock

Makes Remove Friend and Block harmless unless you hold Shift.

- **Without Shift:** nothing is sent to Discord. The person shows as unfriended or blocked on your client for 10 minutes, then comes back.
- **With Shift held on the final click** (the confirm button, if there is one): the real unfriend or block goes through.
- Fakes can follow each other: blocking someone you just fake unfriended shows them as blocked, and the 10 minutes start again. They still go back to what they really were.
- Undoing what is shown (Unblock, Add Friend) ends the fake early. So does a reload or reconnect.

## How it works

One patch on Discord's relationship actions (`removeRelationship` and `addRelationship`), which every unfriend and block button goes through. The fake dispatches the same `RELATIONSHIP_REMOVE` / `RELATIONSHIP_ADD` events the gateway would send, so the whole UI updates as if it were real. The real relationship is kept in memory and restored by a timer. If the plugin itself errors, it skips the real request.

No settings, no stored data.
