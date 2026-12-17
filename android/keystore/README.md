# Sideload signing key

`sideload.p12` signs the APKs that GitHub Actions attaches to each release. It is deliberately committed,
password and all: Android only lets a newer APK install **over** an older one when both are signed with the
same key, so the key has to be stable across builds and the project has no private place to keep secrets.

It grants nothing: the app is sideloaded only (not on Google Play), and anyone can already build their own
APK from this repository. If you ever want a private key instead, add these repository secrets and the
workflow will use them automatically: `ANDROID_KEYSTORE_B64` (base64 of a .p12), `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Users would then have to uninstall once before the first update.
