# MaxCalls

Watch any number of voice channels without joining them, and get notified when someone joins one. It does not make you appear in the channel.

- Right-click a voice or stage channel and tick **Notify Me When Someone Joins**.
- You get a desktop notification per join, at most once a minute per person and channel. Clicking it opens the channel.

## Phone notifications

Create a webhook in a private server of yours (channel settings → Integrations → Webhooks) and paste its URL into the **webhookUrl** setting. Each join is posted there with a mention of you, and Discord's mobile app pushes the mention. Discord normally holds back phone pushes while you are active on desktop.

## How it works

It listens to the voice state updates your client already receives for servers you are in, and checks them against the watched channel ids. Nothing is sent to Discord except the optional webhook post.
