# BotSitter Clients

The web and Android apps for [BotSitter](https://github.com/TechGodHQ/botsitter). Web and mobile come first; a desktop app follows. The structure is copied from [iris-clients](https://github.com/TechGodHQ/iris-clients): one Expo and expo-router code base for web and Android, and a small gateway that holds the service's key.

## Clients own nothing
Clients show what the services hold. A client may keep an unsent draft and its gateway address, and nothing another device would miss. No client-only rule decides what a task needs.

## Links are read live
A Docket ruling or an Iris thread shown in a task is read from the service that owns it. The client stores no copy.

## The API comes from the backend
Use the TypeScript client generated from BotSitter's contract. Never write or generate a second description of the API here. If an operation is missing, it is added in the backend first.

## Keys stay in the gateway
The browser bundle, the app, responses, logs and URLs never hold a service key. Clients talk only to the gateway: same origin on web, the gateway address on Android.

## Test data is made up
Tests and screenshots use synthetic fixtures. Never commit real conversations, names, addresses or hostnames.
