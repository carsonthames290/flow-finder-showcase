# Tasks
- [x] Make PPV the default, preserve its live events and backup players, and verify homepage and player loading (18 live listings, search, single player, and two-stream Multiview checked).
- [x] Repair StrmFree player links after its upstream format change and verify single-stream/multiview loading.
- [x] Investigate the four source listings and playback links.
- [x] Add game search and public source-code shortcuts with source-specific homepages.
- [x] Preserve single-stream and multiview player integration across sources.
- [x] Test search, source isolation, navigation, and playback-link loading.
- [ ] Verify TimStreams live loading when timst.top DNS becomes reliably available; its adapter passed fixture tests, but the final live request could not resolve the provider.
- [x] Confirm StrmFree video playback after the format repair; the sampled Chiefs stream advanced with decoded video, backup switching worked, and two Multiview players loaded valid addresses.
- [ ] Confirm uninterrupted provider video playback; PPV's player loads and accepts Play, but its video host returned a cross-origin access error during testing. Daddy and PitSport playback remains unverified, and Timst DNS is unavailable. These are external-provider blockers.