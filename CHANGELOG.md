# Changelog

## [0.14.2](https://github.com/BlackDark/crunch-it/compare/v0.14.1...v0.14.2) (2027-01-02)


### Refactoring

* **deps:** update dependencies (non-major) ([#253](https://github.com/BlackDark/crunch-it/issues/253)) ([108a7d5](https://github.com/BlackDark/crunch-it/commit/108a7d521de862602b0e70edaa9ca8b6a5e2f724))
* **deps:** update dependency lucide to v1.97.0 ([#259](https://github.com/BlackDark/crunch-it/issues/259)) ([a0b054b](https://github.com/BlackDark/crunch-it/commit/a0b054b8af970aefefa1342f632439b944c99919))


### Dependencies

* **engine:** update dependency @earendil-works/pi-coding-agent to v1.12.0 ([#255](https://github.com/BlackDark/crunch-it/issues/255)) ([32562aa](https://github.com/BlackDark/crunch-it/commit/32562aad880be00789fa2e8ff6d85f29fb91f463))

## [0.14.1](https://github.com/BlackDark/crunch-it/compare/v0.14.0...v0.14.1) (2027-01-01)


### Bug Fixes

* **deps:** update dependency minimatch to v11.0.25 [security] ([#217](https://github.com/BlackDark/crunch-it/issues/217)) ([d1ab236](https://github.com/BlackDark/crunch-it/commit/d1ab2366e9c45e1c1e77dbe85f2de7f21eb08090))
* **web:** join a running access refresh whose read number is already stored ([#251](https://github.com/BlackDark/crunch-it/issues/251)) ([91e2b80](https://github.com/BlackDark/crunch-it/commit/91e2b80f4cc2bd103984eec682f65e44a3c37002))


### Refactoring

* **deps:** update dependency better-auth to v1.7.32 ([#212](https://github.com/BlackDark/crunch-it/issues/212)) ([e840819](https://github.com/BlackDark/crunch-it/commit/e8408190c496842f26567542c0b74e112a2b6d5d))

## [0.14.0](https://github.com/BlackDark/crunch-it/compare/v0.13.3...v0.14.0) (2026-12-26)


### Features

* expose cache-hit, fallback, and attention metrics and harden web UI boundaries ([c692203](https://github.com/BlackDark/crunch-it/commit/c6922030f8713765a912329a19c957bd88e70763))
* harden runner process lifecycle, engine budgets, cohorts, and penultimate-turn wrap-up ([e1eef23](https://github.com/BlackDark/crunch-it/commit/e1eef23149680d616fbf2d30aa415e8355541a2f))


### Bug Fixes

* add Forge HTTP timeouts and widen Retry-After delay handling ([9580b2e](https://github.com/BlackDark/crunch-it/commit/9580b2e48bb9e21799fb796e379021027db66865))
* harden command parsing, symlink export, profile files, and env config ([c51f8bc](https://github.com/BlackDark/crunch-it/commit/c51f8bca6a555d74289a53407d307c5534b6adcc))
* keep Status Comment accurate across retries, shutdown, and incomplete cohorts ([1e4048b](https://github.com/BlackDark/crunch-it/commit/1e4048b4c48c5acd649df322a1d7c942f1c429aa))


### Performance

* index finding(first_run_id), fence web access refreshes across sign-in, and bound OAuth fetch ([c416edb](https://github.com/BlackDark/crunch-it/commit/c416edbe7a6e1b4212ca4eb34f7d2d6e637b0866))


### Refactoring

* **deps:** update dependencies (non-major) ([#201](https://github.com/BlackDark/crunch-it/issues/201)) ([91eaa2a](https://github.com/BlackDark/crunch-it/commit/91eaa2a09e66d864cb3159cea5a37826eb3ff294))
* **deps:** update dependencies (non-major) ([#208](https://github.com/BlackDark/crunch-it/issues/208)) ([589398e](https://github.com/BlackDark/crunch-it/commit/589398e383070d0de98ca6022101944d17da0c9b))


### Dependencies

* **engine:** update dependency @earendil-works/pi-coding-agent to v1.11.0 ([#204](https://github.com/BlackDark/crunch-it/issues/204)) ([2356676](https://github.com/BlackDark/crunch-it/commit/235667621a41a214672cf0551993f6a5ec3a1552))

## [0.13.3](https://github.com/BlackDark/crunch-it/compare/v0.13.2...v0.13.3) (2026-12-25)


### Bug Fixes

* **web:** count Needs attention over the same days as the list it opens ([deb991b](https://github.com/BlackDark/crunch-it/commit/deb991bf22a060a71718f69148d4b6c0cbb44496))
* **web:** hold a Learning's actions while a change to it runs ([d2daf13](https://github.com/BlackDark/crunch-it/commit/d2daf1374df52858c792dabca4503485dddf21e9))
* **web:** keep a Run without model calls from hiding the total cost ([ccf81dd](https://github.com/BlackDark/crunch-it/commit/ccf81ddbdeb3ddf9ea79bb5e2d39836465b6c574))
* **web:** make every page work by keyboard, screen reader and forced colours ([af53ddc](https://github.com/BlackDark/crunch-it/commit/af53ddcd722b738e7d8201ac8b600a0f56550969))
* **web:** stop content from being cut off on phones and mid-size screens ([5a499a2](https://github.com/BlackDark/crunch-it/commit/5a499a243b98fe5ef023c02323dc2dc0d40e79df))
* **web:** stop lists, searches and failed cards from losing what is on screen ([80873bc](https://github.com/BlackDark/crunch-it/commit/80873bc0915fe94b77b801993fea05cd4ea6df94))


### Refactoring

* remove unused code and redundant tests ([#196](https://github.com/BlackDark/crunch-it/issues/196)) ([9a131f7](https://github.com/BlackDark/crunch-it/commit/9a131f70738f3c38925df529cb4a3c11050a88ec))
* **web:** drop unused messages and repeated constants ([b3ba120](https://github.com/BlackDark/crunch-it/commit/b3ba1204925969ae937a3c13edf51632834361dd))


### Documentation

* **web:** drop comments that repeat the names ([44f12a6](https://github.com/BlackDark/crunch-it/commit/44f12a69be2b6f8c22229421b8621c3c343054b2))

## [0.13.2](https://github.com/BlackDark/crunch-it/compare/v0.13.1...v0.13.2) (2026-12-23)


### Bug Fixes

* **review:** keep asking about a resolved Finding until a Review of its file ([53bde82](https://github.com/BlackDark/crunch-it/commit/53bde82f5c14306cf1c5ee3b82c7f2f0d85320db))
* **review:** settle earlier Findings a person resolved or a push took back ([931b5b1](https://github.com/BlackDark/crunch-it/commit/931b5b10c777ed59be6df52c21c20ec2532cce96))

## [0.13.1](https://github.com/BlackDark/crunch-it/compare/v0.13.0...v0.13.1) (2026-12-23)


### Bug Fixes

* **dev:** make the Compose host ports overridable ([#191](https://github.com/BlackDark/crunch-it/issues/191)) ([ff796d8](https://github.com/BlackDark/crunch-it/commit/ff796d8545858cd78afc3b88f3a305125186eb18))
* **server:** judge every open Finding in the files a push changed ([#193](https://github.com/BlackDark/crunch-it/issues/193)) ([e294380](https://github.com/BlackDark/crunch-it/commit/e2943808891207147f56f978c8645a42bb4d8d30))

## [0.13.0](https://github.com/BlackDark/crunch-it/compare/v0.12.1...v0.13.0) (2026-12-22)


### Features

* **server:** set the caps of reply Runs per host, group and Project ([35d3cc9](https://github.com/BlackDark/crunch-it/commit/35d3cc9b36e99d9e72b7c1ba395690eef3663bc4))
* **web:** show the running version with a link to its release ([693cdca](https://github.com/BlackDark/crunch-it/commit/693cdcab328d69dabb8335db0cd230c4041e3c68))


### Bug Fixes

* **server:** answer a thread before the reply Run reaches its cap ([194bc16](https://github.com/BlackDark/crunch-it/commit/194bc1613a7bdaa3b3bc777b81936cf1010499f2))

## [0.12.1](https://github.com/BlackDark/crunch-it/compare/v0.12.0...v0.12.1) (2026-12-22)


### Bug Fixes

* **server:** answer each thread of a reply Run in its own session ([#185](https://github.com/BlackDark/crunch-it/issues/185)) ([96b529a](https://github.com/BlackDark/crunch-it/commit/96b529a1a97e474c9064d231d48889e23e55c47d))
* **server:** answer webhooks in flight before exiting on SIGTERM ([c439b09](https://github.com/BlackDark/crunch-it/commit/c439b0993a134d83c55eb620369ce849998b9d0e))
* **server:** apply group settings when the host config spells a group in another case ([bf8afbf](https://github.com/BlackDark/crunch-it/commit/bf8afbf45ef39cb55001d74245871c0605283ba4))
* **server:** finish a clean shutdown when a publishing transaction fails ([9af78e5](https://github.com/BlackDark/crunch-it/commit/9af78e508cd3b5fc8c0739db18b781c66584be69))
* **server:** keep shutting down when one stop fails ([35ebb42](https://github.com/BlackDark/crunch-it/commit/35ebb42cb9c8617312629fc0323029e1479ebe98))
* **server:** keep the worker alive when a repository or profile cannot be written ([d064d82](https://github.com/BlackDark/crunch-it/commit/d064d8254899589db3f20a3dcf7e8abc84e146aa))
* **server:** order snapshot commits by instant, not by timestamp text ([658b982](https://github.com/BlackDark/crunch-it/commit/658b9821cc710655a5d39ce19d904f12ee50f146))


### Documentation

* **server:** put doc comments back on the functions they describe ([d72be7e](https://github.com/BlackDark/crunch-it/commit/d72be7efa0f09cb31469cf61d4da7852408d3ad7))

## [0.12.0](https://github.com/BlackDark/crunch-it/compare/v0.11.0...v0.12.0) (2026-12-21)


### Features

* **server:** review files over GitLab's diff limit from the checkout ([#182](https://github.com/BlackDark/crunch-it/issues/182)) ([a9cf0e7](https://github.com/BlackDark/crunch-it/commit/a9cf0e75527a069f1ef8e5ecda9a90f47d8a1a48))
* **web:** Budget caps in the navigation ([b0d5e28](https://github.com/BlackDark/crunch-it/commit/b0d5e28e5066b1097a3e6d17a7849904a0eed226))
* **web:** page every list 25 rows at a time ([e611246](https://github.com/BlackDark/crunch-it/commit/e61124678d86ca7c76d7686e40f3974b5e5c8d14))


### Bug Fixes

* **web:** show the current data after a list returns to an earlier view ([f999a79](https://github.com/BlackDark/crunch-it/commit/f999a799ff7d3ba1ec270c8e9d4344a2efa765cc))

## [0.11.0](https://github.com/BlackDark/crunch-it/compare/v0.10.1...v0.11.0) (2026-12-21)


### Features

* **web:** Budget caps page with filters ([90518a6](https://github.com/BlackDark/crunch-it/commit/90518a604ca07497d0a2029f8de2310be459f3ae))
* **web:** hide silent skips from lists and counts by default ([41e8122](https://github.com/BlackDark/crunch-it/commit/41e81223c098104ce461f4fb3edd0e43fae74bed))
* **web:** latest Reviews on the Overview ([275a531](https://github.com/BlackDark/crunch-it/commit/275a531f76cd5e4e4113029bf946328166ca6b4a))
* **web:** page the Usage table 25 rows at a time ([c25a64e](https://github.com/BlackDark/crunch-it/commit/c25a64ed4dc798482e1880882e03a8684878705e))
* **web:** sort Change Requests by their latest Run by default ([1f4f6ae](https://github.com/BlackDark/crunch-it/commit/1f4f6ae7ec04ad2ee9a60cc8ffd5c8d167b2dbc7))


### Bug Fixes

* **web:** keep the page when a filter's options load ([3c9601e](https://github.com/BlackDark/crunch-it/commit/3c9601eb14871709ff9392cfe81c01ef4924d666))


### Performance

* **server:** read the budget caps' spend in one query ([6a244eb](https://github.com/BlackDark/crunch-it/commit/6a244eb37f93bedf5506598defd5fd3bf2c167bc))


### Refactoring

* **deps:** update dependency lucide to v1.94.0 ([#177](https://github.com/BlackDark/crunch-it/issues/177)) ([ebd8e0d](https://github.com/BlackDark/crunch-it/commit/ebd8e0d558540534e83b8f18b88abd515d6dbe4f))
* **server:** share the silent skip stop reasons ([c3aa8f0](https://github.com/BlackDark/crunch-it/commit/c3aa8f008fa01bcf894c95473bbf3f38f65d3d7b))

## [0.10.1](https://github.com/BlackDark/crunch-it/compare/v0.10.0...v0.10.1) (2026-12-19)


### Refactoring

* **deps:** update dependencies (non-major) ([#172](https://github.com/BlackDark/crunch-it/issues/172)) ([3b565eb](https://github.com/BlackDark/crunch-it/commit/3b565ebcce3c9ee043737e8689ad4eab7466ef28))
* **deps:** update dependency lucide to v1.93.0 ([#175](https://github.com/BlackDark/crunch-it/issues/175)) ([2ef36dd](https://github.com/BlackDark/crunch-it/commit/2ef36dd207ce2cfcef1f24dc3b6b11e5dc526746))

## [0.10.0](https://github.com/BlackDark/crunch-it/compare/v0.9.0...v0.10.0) (2026-12-16)


### Features

* **onboarding:** leave Projects shared into a group out with includeShared ([92c5977](https://github.com/BlackDark/crunch-it/commit/92c597769db917d94e198563680b0ae054fc2393)), closes [#161](https://github.com/BlackDark/crunch-it/issues/161)


### Bug Fixes

* **onboarding:** stop retrying a webhook GitLab refused with 403 ([#162](https://github.com/BlackDark/crunch-it/issues/162)) ([005ee48](https://github.com/BlackDark/crunch-it/commit/005ee48b5945e7d66ab3864648004e65f317a024)), closes [#160](https://github.com/BlackDark/crunch-it/issues/160)

## [0.9.0](https://github.com/BlackDark/crunch-it/compare/v0.8.0...v0.9.0) (2026-12-15)


### Features

* **ingress:** receive events through a GitLab group webhook ([365549c](https://github.com/BlackDark/crunch-it/commit/365549ce59c14201f2921cd09073844de47dd57d)), closes [#157](https://github.com/BlackDark/crunch-it/issues/157)

## [0.8.0](https://github.com/BlackDark/crunch-it/compare/v0.7.1...v0.8.0) (2026-12-15)


### Features

* **publishing:** count a reply Run's cost in the Status Comment when it ends ([25968b6](https://github.com/BlackDark/crunch-it/commit/25968b6f1cfb7132cc49b19d87d8da8d50ae3b6f)), closes [#150](https://github.com/BlackDark/crunch-it/issues/150)
* **web:** acknowledge Runs that need attention ([8e227f1](https://github.com/BlackDark/crunch-it/commit/8e227f1d7720076343ef682e2fd7f2fd6b27105e)), closes [#151](https://github.com/BlackDark/crunch-it/issues/151)
* **web:** show the token split behind each token total ([00d742a](https://github.com/BlackDark/crunch-it/commit/00d742a2b86bf2d30c8e06dc5f2d8c0bc61d267e)), closes [#152](https://github.com/BlackDark/crunch-it/issues/152)


### Refactoring

* **deps:** pin dependency @ast-grep/napi to 0.51.4 ([#139](https://github.com/BlackDark/crunch-it/issues/139)) ([23c0d51](https://github.com/BlackDark/crunch-it/commit/23c0d51e162033bf4dfd6ef29e82a111d6c39884))
* **web:** move the attention rule into its own module ([195706d](https://github.com/BlackDark/crunch-it/commit/195706d0d14fa019c7d22d368003937500963284))

## [0.7.1](https://github.com/BlackDark/crunch-it/compare/v0.7.0...v0.7.1) (2026-12-14)


### Bug Fixes

* **engine:** cap reply turns per discussion and keep submitted replies ([8448575](https://github.com/BlackDark/crunch-it/commit/844857575433b5bb8775b31514d6c798f28cf83b)), closes [#146](https://github.com/BlackDark/crunch-it/issues/146)
* **publishing:** post what a capped reply Run answered, and a stop note ([422cc8e](https://github.com/BlackDark/crunch-it/commit/422cc8e2d7d4bbc3d866e35b46d6807dc289447b)), closes [#146](https://github.com/BlackDark/crunch-it/issues/146)
* **web:** show the cap a budget_exceeded Run reached in its stop notice ([bc7cd95](https://github.com/BlackDark/crunch-it/commit/bc7cd956f55fe3207fc7ace0f2d9b6f169da7c5e))

## [0.7.0](https://github.com/BlackDark/crunch-it/compare/v0.6.1...v0.7.0) (2026-12-13)


### Features

* **engine:** add commit context, eval harness, and review checklists ([#132](https://github.com/BlackDark/crunch-it/issues/132)) ([3838e2c](https://github.com/BlackDark/crunch-it/commit/3838e2cebc9ce8e6cdb494a1d53b082d9aa26bde))
* **engine:** add confined ast_search and large-MR cohorting ([#136](https://github.com/BlackDark/crunch-it/issues/136)) ([741a436](https://github.com/BlackDark/crunch-it/commit/741a43630fbbd6fbfe7f38d839d05ea5cbad1ac7)), closes [#127](https://github.com/BlackDark/crunch-it/issues/127)
* **engine:** improve review prompt, numbered diffs, and anchor checks ([#124](https://github.com/BlackDark/crunch-it/issues/124)) ([fe70fa7](https://github.com/BlackDark/crunch-it/commit/fe70fa74a2badc83371ff01a327dae28e6af7620)), closes [#122](https://github.com/BlackDark/crunch-it/issues/122)
* **engine:** split review phases, isolate walkthrough, add verify pass ([#125](https://github.com/BlackDark/crunch-it/issues/125)) ([7931089](https://github.com/BlackDark/crunch-it/commit/793108962ded228567502630b2de827e42d6704d)), closes [#123](https://github.com/BlackDark/crunch-it/issues/123)


### Refactoring

* **deps:** update dependency @earendil-works/pi-coding-agent to v1.9.0 ([#135](https://github.com/BlackDark/crunch-it/issues/135)) ([ce162ec](https://github.com/BlackDark/crunch-it/commit/ce162ec98275eb354ca53d4f6282fe9f9f1c492e))
* **deps:** update dependency hono to v5.0.1 ([#138](https://github.com/BlackDark/crunch-it/issues/138)) ([39043e5](https://github.com/BlackDark/crunch-it/commit/39043e53fc7d4324200da9237c798f80e942ce35))


### Documentation

* add GitLab review comment screenshots ([155d2af](https://github.com/BlackDark/crunch-it/commit/155d2afd76b542eff478450513d5ee2fe2a90412)), closes [#118](https://github.com/BlackDark/crunch-it/issues/118)

## [0.6.1](https://github.com/BlackDark/crunch-it/compare/v0.6.0...v0.6.1) (2026-12-12)


### Refactoring

* **deps:** update dependencies (non-major) ([#111](https://github.com/BlackDark/crunch-it/issues/111)) ([b91ea92](https://github.com/BlackDark/crunch-it/commit/b91ea92fa79e1c8b88227cedb720a4c3052ff43d))
* **deps:** update hono to v5 and switch to Bun.serve + @hono/bun ([f73577a](https://github.com/BlackDark/crunch-it/commit/f73577a0e6400abe1d96852daf34b7b24529ce74)), closes [#117](https://github.com/BlackDark/crunch-it/issues/117)
* **server:** consolidate duplicated helpers and remove dead code ([5f570a0](https://github.com/BlackDark/crunch-it/commit/5f570a0b9bda91d0d7f9fb868ec1f9391c8af974))
* **web:** adopt Kobalte Tabs, fix Solid 2 reactivity, and deduplicate UI ([12ba088](https://github.com/BlackDark/crunch-it/commit/12ba0884f1d95a5c6a0f3f9a42ad3bb58ed3c23f))


### Documentation

* add web app screenshots to README and features ([de5b928](https://github.com/BlackDark/crunch-it/commit/de5b928a0e4c18d0c86709807405d17c2adf4396)), closes [#118](https://github.com/BlackDark/crunch-it/issues/118)
* remove obsolete prior-art doc and tighten stale documentation ([8c2daca](https://github.com/BlackDark/crunch-it/commit/8c2dacab29f641716a6ee34b14eda1aaa65ac307))

## [0.6.0](https://github.com/BlackDark/crunch-it/compare/v0.5.0...v0.6.0) (2026-12-11)


### Features

* cost per model and Purpose on Overview, Usage and the CLI ([#101](https://github.com/BlackDark/crunch-it/issues/101)) ([cfb240f](https://github.com/BlackDark/crunch-it/commit/cfb240fbbaac0178597e0ffaa48c4ddb28bc06cb)), closes [#84](https://github.com/BlackDark/crunch-it/issues/84)
* **notes:** answer pause and resume, and box a paused merge request ([#94](https://github.com/BlackDark/crunch-it/issues/94)) ([fa40fb5](https://github.com/BlackDark/crunch-it/commit/fa40fb5aa7c2875d23c82873478a767dbafc1c8e)), closes [#80](https://github.com/BlackDark/crunch-it/issues/80)
* **onboarding:** explain a hook set up with a secret token ([#95](https://github.com/BlackDark/crunch-it/issues/95)) ([9155ac1](https://github.com/BlackDark/crunch-it/commit/9155ac16cbd2faad47fae676b36f83f505cbf6ea))
* optional Change Request author column and filter in the web app ([#104](https://github.com/BlackDark/crunch-it/issues/104)) ([2647447](https://github.com/BlackDark/crunch-it/commit/26474472e519191e504b09a46d8ca1d5c90095da))
* Runs page with the queue, and queue and attention cards on Overview ([#105](https://github.com/BlackDark/crunch-it/issues/105)) ([49cf926](https://github.com/BlackDark/crunch-it/commit/49cf926d95ee5836c1ed134938d48bf95bc22350)), closes [#86](https://github.com/BlackDark/crunch-it/issues/86)
* show a Project's effective settings and where each comes from ([#103](https://github.com/BlackDark/crunch-it/issues/103)) ([000ee73](https://github.com/BlackDark/crunch-it/commit/000ee7372f7b3ac063283d29e7b27b67c3e73620)), closes [#88](https://github.com/BlackDark/crunch-it/issues/88)
* store the Purpose of model calls and Change Request titles ([#98](https://github.com/BlackDark/crunch-it/issues/98)) ([64faa13](https://github.com/BlackDark/crunch-it/commit/64faa13d5e0286dce8a879235e7ba5b290c8ec95)), closes [#83](https://github.com/BlackDark/crunch-it/issues/83)
* **web:** add Change Request, Run and Project pages ([#102](https://github.com/BlackDark/crunch-it/issues/102)) ([be671a7](https://github.com/BlackDark/crunch-it/commit/be671a7f1ac4b359d669e4cb03c0705c29f6e1c8)), closes [#85](https://github.com/BlackDark/crunch-it/issues/85)


### Bug Fixes

* **engine:** fail fast on a model request the endpoint rejects ([#93](https://github.com/BlackDark/crunch-it/issues/93)) ([1847ef0](https://github.com/BlackDark/crunch-it/commit/1847ef04ebddece5e98b8f869c214a85256b4d1f))
* **engine:** post only the reply handed to submit_reply ([a26856c](https://github.com/BlackDark/crunch-it/commit/a26856c6113cf3d91dcc7578f428fe80ea60e90b)), closes [#78](https://github.com/BlackDark/crunch-it/issues/78)
* **publishing:** send the reviewer state only when it changes ([#91](https://github.com/BlackDark/crunch-it/issues/91)) ([0a3a6f0](https://github.com/BlackDark/crunch-it/commit/0a3a6f00848cd254575153b34d12284f1c8187d0))
* **web:** polish every screen of the web app ([#107](https://github.com/BlackDark/crunch-it/issues/107)) ([1642a48](https://github.com/BlackDark/crunch-it/commit/1642a48d39bfe6dd5d8ee529f66cd02e208691cf))
* **web:** second UI review pass on every screen ([#108](https://github.com/BlackDark/crunch-it/issues/108)) ([3e106ea](https://github.com/BlackDark/crunch-it/commit/3e106eaba8f447c59fefda150fa7601b511fb85d))


### Documentation

* define Purpose and defer web app follow-ups ([#89](https://github.com/BlackDark/crunch-it/issues/89)) ([74a9fdc](https://github.com/BlackDark/crunch-it/commit/74a9fdcebdb2eeda2c46680907fe4fb56546c99b))
* run slow suites only when needed and compact the testing guide ([#100](https://github.com/BlackDark/crunch-it/issues/100)) ([c3b493a](https://github.com/BlackDark/crunch-it/commit/c3b493aac2ed276d0cf711f6b1ff0d636fb164be))

## [0.5.0](https://github.com/BlackDark/crunch-it/compare/v0.4.0...v0.5.0) (2026-12-10)


### Features

* create, edit, promote and restore Learnings in the web app ([#66](https://github.com/BlackDark/crunch-it/issues/66)) ([6d0c893](https://github.com/BlackDark/crunch-it/commit/6d0c893cb059e277c149096c45eb53efc9dce6ae))
* **scheduling:** name the head check that superseded a Run ([cc0519d](https://github.com/BlackDark/crunch-it/commit/cc0519de519d5210a84db52b9ba7e484bb6f45ed))
* **web:** add the crunch-it logo ([#68](https://github.com/BlackDark/crunch-it/issues/68)) ([273d08b](https://github.com/BlackDark/crunch-it/commit/273d08bbfe6f6659e8300cf43095d5c5c5e94dca))
* **web:** add the web app with sign-in through the Forge ([10618e8](https://github.com/BlackDark/crunch-it/commit/10618e88590c1369f0d5041f3624ce8887fde4c2))
* **web:** show Finding precision per category on Usage ([#67](https://github.com/BlackDark/crunch-it/issues/67)) ([5aabd59](https://github.com/BlackDark/crunch-it/commit/5aabd59adbc28ccc4c4f5a4a13793effeaa154a5)), closes [#43](https://github.com/BlackDark/crunch-it/issues/43)


### Bug Fixes

* **repo-cache:** wait for a merge request ref that lags the API head ([dcefcb5](https://github.com/BlackDark/crunch-it/commit/dcefcb5b93055671422ad3870a2d1227d5b5bcc0))
* **web:** key lists of server data by a stable field ([71d1a79](https://github.com/BlackDark/crunch-it/commit/71d1a7951012e812b78c65604d7dec1d4e1f2cc0))


### Refactoring

* **server:** keep the web API's routes thin ([19e93d4](https://github.com/BlackDark/crunch-it/commit/19e93d468037ec6848130ac88d3230539cf3d17f))
* share trailing-slash and Forge lookup helpers ([8dced01](https://github.com/BlackDark/crunch-it/commit/8dced01f738d3958de6712389df52d307657a5c4))


### Documentation

* record what this pass learned in AGENTS.md ([6f89b38](https://github.com/BlackDark/crunch-it/commit/6f89b38a259f27f59dad225252507b2cf3bc0ffc))
* slim the README, move details to docs/ and CONTRIBUTING.md ([#71](https://github.com/BlackDark/crunch-it/issues/71)) ([3f25a08](https://github.com/BlackDark/crunch-it/commit/3f25a08d2e376e466dde7b90a94db483efe1690e))

## [0.4.0](https://github.com/BlackDark/crunch-it/compare/v0.3.0...v0.4.0) (2026-12-09)


### Features

* **budgets:** monthly caps and caps per group and Project ([caa30fe](https://github.com/BlackDark/crunch-it/commit/caa30fe92accef6cf8ef7c8a7171f68ca44a465c)), closes [#48](https://github.com/BlackDark/crunch-it/issues/48)

## [0.3.0](https://github.com/BlackDark/crunch-it/compare/v0.2.0...v0.3.0) (2026-12-09)


### Features

* **config:** stack group settings across ancestor groups ([0442871](https://github.com/BlackDark/crunch-it/commit/044287139416fdcd15266f102dbb2f66905c10b6)), closes [#44](https://github.com/BlackDark/crunch-it/issues/44)
* **learnings:** teach the Bot User Project conventions (experimental) ([ba82da3](https://github.com/BlackDark/crunch-it/commit/ba82da3f6597eddd01d7cb9ef3b1a484c1c7295f)), closes [#47](https://github.com/BlackDark/crunch-it/issues/47)
* **metrics:** serve Prometheus metrics on their own port ([f909e64](https://github.com/BlackDark/crunch-it/commit/f909e64aacd002defa77b6d616b32e65dff50727)), closes [#46](https://github.com/BlackDark/crunch-it/issues/46)
* **usage:** report cost and usage per Project and group ([21a48cc](https://github.com/BlackDark/crunch-it/commit/21a48cc92013de05b518838c1ba61c4eee355473)), closes [#45](https://github.com/BlackDark/crunch-it/issues/45)

## [0.2.0](https://github.com/BlackDark/crunch-it/compare/v0.1.1...v0.2.0) (2026-12-09)


### Features

* show a reviewer guide in the Status Comment ([2a0288a](https://github.com/BlackDark/crunch-it/commit/2a0288a9ffcf12f69a379d5f9ad7b22d6c849c2e)), closes [#31](https://github.com/BlackDark/crunch-it/issues/31)


### Bug Fixes

* **core:** strip the --!&gt; comment end and trim note bodies without a regex ([01fb5c3](https://github.com/BlackDark/crunch-it/commit/01fb5c36edcb541a32f2a5e2542230078d8cb8d8)), closes [#29](https://github.com/BlackDark/crunch-it/issues/29)
* **forge:** return a response body that breaks off as a result ([1ab6919](https://github.com/BlackDark/crunch-it/commit/1ab6919dfc027304bd40e83f6a12d791283f12e9)), closes [#25](https://github.com/BlackDark/crunch-it/issues/25)
* **onboarding:** disable projects of removed forges and forget switched hooks ([9033a79](https://github.com/BlackDark/crunch-it/commit/9033a7986a9f536fb494c50696054d599ad64aa5)), closes [#25](https://github.com/BlackDark/crunch-it/issues/25)


### Refactoring

* **deps:** update dependency minimatch to v11.0.10 [security] ([#54](https://github.com/BlackDark/crunch-it/issues/54)) ([757cb09](https://github.com/BlackDark/crunch-it/commit/757cb0951b60b8371950a4cde2c7416d760a456b))


### Documentation

* name the role tests among the empty-database tests ([08734c8](https://github.com/BlackDark/crunch-it/commit/08734c87821678456bf3dcc3cbe773e9ef2d86f9)), closes [#35](https://github.com/BlackDark/crunch-it/issues/35)
* record decisions for learnings and stacked group settings ([#50](https://github.com/BlackDark/crunch-it/issues/50)) ([8981dfa](https://github.com/BlackDark/crunch-it/commit/8981dfa36c8d5e2a099e757c499e9f911f04819d))

## [0.1.1](https://github.com/BlackDark/crunch-it/compare/v0.1.0...v0.1.1) (2026-12-08)


### Bug Fixes

* show a failed Run in the Status Comment when it has no error to show ([1badfc3](https://github.com/BlackDark/crunch-it/commit/1badfc35f3b6c817b6453011c121d49689b5926f))

## 0.1.0 (2026-12-08)


### Features

* approve unless a blocking Finding is open ([d351535](https://github.com/BlackDark/crunch-it/commit/d351535a4ece104ca816d1dd455a86826e0c6e6e))
* ask the model for Markdown code formatting ([1cf941c](https://github.com/BlackDark/crunch-it/commit/1cf941c0351eea691c91cfecf114d65fc4afef9a))
* calmer Status Comment with boxes only where the reader acts ([ff8c4c6](https://github.com/BlackDark/crunch-it/commit/ff8c4c66dae77bddbdf597bdb3d991aa56c630dd))
* **core:** accept the forge allow-list and webhook secrets in host config ([b7d2fbd](https://github.com/BlackDark/crunch-it/commit/b7d2fbd271019a3ff14be3ef69562076d7dc5130)), closes [#14](https://github.com/BlackDark/crunch-it/issues/14)
* **core:** add the Verdict policy and the approval and budget config keys ([32fda3a](https://github.com/BlackDark/crunch-it/commit/32fda3af0d015bd9e034334a1d443541103cfbb0)), closes [#13](https://github.com/BlackDark/crunch-it/issues/13)
* **core:** add the versioned Run protocol and snapshot schemas ([02e3656](https://github.com/BlackDark/crunch-it/commit/02e365660c17ff2c9a041ae7d55d562e8ab082d8)), closes [#6](https://github.com/BlackDark/crunch-it/issues/6)
* **core:** derive and verify webhook signing tokens ([c6b2bad](https://github.com/BlackDark/crunch-it/commit/c6b2bad4359f3a5c4c8bd8dae64be552e6c65f8c)), closes [#14](https://github.com/BlackDark/crunch-it/issues/14)
* **core:** read command overrides and the reply role from the host config ([8504f76](https://github.com/BlackDark/crunch-it/commit/8504f76a5f74e4acd0f8d69f19c6cac663b8ec66)), closes [#9](https://github.com/BlackDark/crunch-it/issues/9)
* **core:** render sanitised note bodies with a last-line marker ([ee43cf8](https://github.com/BlackDark/crunch-it/commit/ee43cf8603a9a2bb725745c528532d44c43fab9e)), closes [#7](https://github.com/BlackDark/crunch-it/issues/7)
* **core:** resolve review config layers with a generated JSON Schema ([e91fe5f](https://github.com/BlackDark/crunch-it/commit/e91fe5f6aacb65ce787625ba8be75d5ae5da3152)), closes [#10](https://github.com/BlackDark/crunch-it/issues/10)
* **core:** select the Findings a Review publishes from the review config ([78b89a2](https://github.com/BlackDark/crunch-it/commit/78b89a21e65154c12418e91cd9ea397d60dfcb5f)), closes [#10](https://github.com/BlackDark/crunch-it/issues/10)
* **core:** validate branch names before they reach git ([901daa4](https://github.com/BlackDark/crunch-it/commit/901daa4833de8c8de1722559279db5bd1b5a2907)), closes [#5](https://github.com/BlackDark/crunch-it/issues/5)
* **core:** validate Pi Profile specs and gate web tools on config and host ([ed56a04](https://github.com/BlackDark/crunch-it/commit/ed56a04870ebb4ec63e39213d54c2a2d3087a648)), closes [#12](https://github.com/BlackDark/crunch-it/issues/12)
* **engine:** append config instructions to every prompt and accept host prompt replacements ([256733e](https://github.com/BlackDark/crunch-it/commit/256733e891f14845faf66fd0aadf1f12c6b66017)), closes [#10](https://github.com/BlackDark/crunch-it/issues/10)
* give each Finding a short title ([c3c6edf](https://github.com/BlackDark/crunch-it/commit/c3c6edfb4d8970d3c8748a2b4cd08de83cd6d4da))
* one-line Finding headline and a fixed mark on resolved threads ([7fe0bc6](https://github.com/BlackDark/crunch-it/commit/7fe0bc6699f0bd3495dcffd1f0fcbf3787893374))
* react with 👀 on the note that started a Run ([8235e00](https://github.com/BlackDark/crunch-it/commit/8235e00c7c68340f08a2aab6575cd67a8ae4a70f))
* redesign the Status Comment and Finding notes ([0d742b4](https://github.com/BlackDark/crunch-it/commit/0d742b4ac17062020bc825a440a814a1ed7b5df3))
* **server:** accept signed GitLab webhooks into the event inbox ([0c436d1](https://github.com/BlackDark/crunch-it/commit/0c436d14f699bb3a2c722ce539d183074a0ac6e5)), closes [#3](https://github.com/BlackDark/crunch-it/issues/3)
* **server:** add change_request and event tables ([bff80f4](https://github.com/BlackDark/crunch-it/commit/bff80f4b79903507367aeef98d7955a730dd3724)), closes [#3](https://github.com/BlackDark/crunch-it/issues/3)
* **server:** add crunch-it migrate with the forge_instance table ([c6e7d32](https://github.com/BlackDark/crunch-it/commit/c6e7d324c9a7cb40049fe05c1c1696dba77e11ed)), closes [#2](https://github.com/BlackDark/crunch-it/issues/2)
* **server:** add crunch-it webhook token and webhook sync ([a8b663d](https://github.com/BlackDark/crunch-it/commit/a8b663d8aa605462bded56e2955de9f8f9bc227e)), closes [#14](https://github.com/BlackDark/crunch-it/issues/14)
* **server:** add run table and change request lease columns ([55749e9](https://github.com/BlackDark/crunch-it/commit/55749e9fde8b405c04095a7b9e447721a4b117f8)), closes [#4](https://github.com/BlackDark/crunch-it/issues/4)
* **server:** add the finding table, bulk_published_at and the Status Comment id ([7104704](https://github.com/BlackDark/crunch-it/commit/7104704f07a5675818fba148bff43b470f6ab0cd)), closes [#7](https://github.com/BlackDark/crunch-it/issues/7)
* **server:** add the GitLab calls for Reviews and read instance capabilities ([d4a17c3](https://github.com/BlackDark/crunch-it/commit/d4a17c38ed0b912e475d5c4d9a51aefedea94239)), closes [#7](https://github.com/BlackDark/crunch-it/issues/7)
* **server:** answer thread replies and run commands from notes ([c85fa0b](https://github.com/BlackDark/crunch-it/commit/c85fa0bdc5b0fe4b9e7ab00ed92ae26dd6cd44bd)), closes [#9](https://github.com/BlackDark/crunch-it/issues/9)
* **server:** build pending Pi Profile specs in the builder role ([b68cac6](https://github.com/BlackDark/crunch-it/commit/b68cac690430a9f013de1dd3a571fb911ec20187)), closes [#12](https://github.com/BlackDark/crunch-it/issues/12)
* **server:** cancel review Runs on a newer push and supersede their retries ([0c402a9](https://github.com/BlackDark/crunch-it/commit/0c402a96b5915e81115c7a62d9f182f7ad114819)), closes [#18](https://github.com/BlackDark/crunch-it/issues/18)
* **server:** cancel Runs on merge and close and queue one cleanup Run ([145c87c](https://github.com/BlackDark/crunch-it/commit/145c87c943be501a3a0d747d2f245e74de09f1ff)), closes [#18](https://github.com/BlackDark/crunch-it/issues/18)
* **server:** coalesce events into queued Runs and claim them under a lease ([285f19a](https://github.com/BlackDark/crunch-it/commit/285f19a5d05b2c10834887ed4c6be5dcc692d5e5)), closes [#4](https://github.com/BlackDark/crunch-it/issues/4)
* **server:** configure the repo cache and sweep it from the worker ([0a0df1c](https://github.com/BlackDark/crunch-it/commit/0a0df1cfe0c061a4fdba349519db9f1fb13d4c66)), closes [#5](https://github.com/BlackDark/crunch-it/issues/5)
* **server:** enforce per-Run, daily and hourly budgets ([a02a349](https://github.com/BlackDark/crunch-it/commit/a02a349b7e83221ce20bb39c3d1e2a85f4a7648a)), closes [#13](https://github.com/BlackDark/crunch-it/issues/13)
* **server:** execute claimed Runs with the engine in development mode ([479795a](https://github.com/BlackDark/crunch-it/commit/479795ad0589f99942228181843ffed9787585f8)), closes [#6](https://github.com/BlackDark/crunch-it/issues/6)
* **server:** manage Pi Profile specs with crunch-it profile ([e288ab0](https://github.com/BlackDark/crunch-it/commit/e288ab0157230f00e3be980e092a168e8267ca97)), closes [#12](https://github.com/BlackDark/crunch-it/issues/12)
* **server:** model roles with a fallback, and stored model calls priced by the host ([945e386](https://github.com/BlackDark/crunch-it/commit/945e386c00562f5ca19ca1dd689abdaa6a93f8a3)), closes [#11](https://github.com/BlackDark/crunch-it/issues/11)
* **server:** onboard forges and projects from the allow-list ([e00da26](https://github.com/BlackDark/crunch-it/commit/e00da26062cfa5e249aae247d2bcaec8c1bf26d0)), closes [#14](https://github.com/BlackDark/crunch-it/issues/14)
* **server:** publish a Review and the Status Comment on GitLab ([16d9320](https://github.com/BlackDark/crunch-it/commit/16d9320a31a8279702d215de1645f98322624f0b)), closes [#7](https://github.com/BlackDark/crunch-it/issues/7)
* **server:** publish the Verdict policy, approve, and check the author's role ([128060a](https://github.com/BlackDark/crunch-it/commit/128060af1b3e3261020c0675c16000babc30e931)), closes [#13](https://github.com/BlackDark/crunch-it/issues/13)
* **server:** reap Runs whose lease expired inside the claim path ([48c1ec8](https://github.com/BlackDark/crunch-it/commit/48c1ec8196491e680c4bd7c9cc59e00e8d7d7b5d)), closes [#18](https://github.com/BlackDark/crunch-it/issues/18)
* **server:** record which dismissed Finding a pending one replaces ([8d66f4f](https://github.com/BlackDark/crunch-it/commit/8d66f4f2997afabe083a3a09a40e35b2f3505cb9)), closes [#19](https://github.com/BlackDark/crunch-it/issues/19)
* **server:** release active Runs on SIGTERM without using an attempt ([476d53e](https://github.com/BlackDark/crunch-it/commit/476d53eaacb38a367227bd6db7c023ba083b9be4)), closes [#18](https://github.com/BlackDark/crunch-it/issues/18)
* **server:** repo cache with a throwaway Run directory per Run ([42ff0d1](https://github.com/BlackDark/crunch-it/commit/42ff0d1770dc83ae7064dc22e6276a3605d0e3f6)), closes [#5](https://github.com/BlackDark/crunch-it/issues/5)
* **server:** resolve each Run's config layers, config ref and Context Ref ([6da34c6](https://github.com/BlackDark/crunch-it/commit/6da34c6360e9cbb6d15f0fd3165815d1a23d28a7)), closes [#10](https://github.com/BlackDark/crunch-it/issues/10)
* **server:** resume publishing Runs from their plan and back off on transient Forge errors ([e605627](https://github.com/BlackDark/crunch-it/commit/e605627431e6c7021c89863ddaf947c3be13ccd4)), closes [#18](https://github.com/BlackDark/crunch-it/issues/18)
* **server:** resume publishing Runs from their plan and reconcile pending Findings ([259dc33](https://github.com/BlackDark/crunch-it/commit/259dc338ab094173df6ddc302f831bb54863639e)), closes [#19](https://github.com/BlackDark/crunch-it/issues/19)
* **server:** retry failed Runs from retry_wait after 15 and 60 seconds ([2d98685](https://github.com/BlackDark/crunch-it/commit/2d986853966243344914b8bc0a98db10e497fe96)), closes [#18](https://github.com/BlackDark/crunch-it/issues/18)
* **server:** review incrementally and track the Finding lifecycle ([c0a65eb](https://github.com/BlackDark/crunch-it/commit/c0a65ebe97fb5acead2583cb88abcbad8534954f)), closes [#8](https://github.com/BlackDark/crunch-it/issues/8)
* **server:** run each Run on the active Pi Profile with its allowed web tools ([7083647](https://github.com/BlackDark/crunch-it/commit/7083647897da239348aaabf1b3f4432f43e351ab)), closes [#12](https://github.com/BlackDark/crunch-it/issues/12)
* **server:** run review Runs from the worker roles with configured models ([5d60e23](https://github.com/BlackDark/crunch-it/commit/5d60e23f48872b87fb44cd014961da44ec66d46e)), closes [#7](https://github.com/BlackDark/crunch-it/issues/7)
* **server:** run the engine behind the runner's control socket ([8482ace](https://github.com/BlackDark/crunch-it/commit/8482aceadc44b5b206c235da13ca297c6f230764)), closes [#17](https://github.com/BlackDark/crunch-it/issues/17)
* **server:** run the pi engine as a child process with a scenario model ([f3963a6](https://github.com/BlackDark/crunch-it/commit/f3963a6d4b8633f33b774fd68a7a265b3b573260)), closes [#6](https://github.com/BlackDark/crunch-it/issues/6)
* **server:** run the worker loop and the scheduler on the server roles ([ab4d1de](https://github.com/BlackDark/crunch-it/commit/ab4d1de329d1dca03c61a9246512f464f939424e)), closes [#4](https://github.com/BlackDark/crunch-it/issues/4)
* **server:** serve webhook ingress on the api role ([c53282c](https://github.com/BlackDark/crunch-it/commit/c53282c0dcfc62d791c86c03f939184121a3704d)), closes [#3](https://github.com/BlackDark/crunch-it/issues/3)
* **server:** show tokens, cost and failures in the Status Comment ([de5c5c4](https://github.com/BlackDark/crunch-it/commit/de5c5c4b986c18417abbf7d1762d922d5a4def14)), closes [#11](https://github.com/BlackDark/crunch-it/issues/11)
* **server:** start each role with a health endpoint ([738f35d](https://github.com/BlackDark/crunch-it/commit/738f35d60984375ba2a33d833f8e84d1bed8d5dc)), closes [#2](https://github.com/BlackDark/crunch-it/issues/2)
* **server:** store Pi Profile specs and their tarballs in Postgres ([76c5e02](https://github.com/BlackDark/crunch-it/commit/76c5e02c631f4d9b7710248aaea58baa43b0add9)), closes [#12](https://github.com/BlackDark/crunch-it/issues/12)
* set a reasoning level per model role ([8d342c3](https://github.com/BlackDark/crunch-it/commit/8d342c3a4ff876b3548b21039d00c1200cacfc98))
* validate host config per role at start ([0ee8573](https://github.com/BlackDark/crunch-it/commit/0ee85734e6cd10d638c48fff7b51c679323f09ab)), closes [#2](https://github.com/BlackDark/crunch-it/issues/2)


### Bug Fixes

* ignore git's stdin EPIPE and give the engine abort test a CI-sized wait ([625f372](https://github.com/BlackDark/crunch-it/commit/625f372eed866b32fd5b1964a0581c936135e145))
* **server:** fetch blobs into the repo cache without negotiation ([891abe6](https://github.com/BlackDark/crunch-it/commit/891abe6a94171b92f7404defd04def6a9396a23d))
* **server:** give onboarding its own database client ([3e56646](https://github.com/BlackDark/crunch-it/commit/3e56646e31b5e602c4e1e7abb45ce7f801e81198))
* **server:** keep a notification that arrives during a claim ([57e85e0](https://github.com/BlackDark/crunch-it/commit/57e85e016c8f3497200d1fe5a632ace0fed498d0)), closes [#18](https://github.com/BlackDark/crunch-it/issues/18)
* show the Verdict that took effect, weighed on its own Findings ([8338458](https://github.com/BlackDark/crunch-it/commit/833845861a9024aa06475c613c6308bf34ff7ecc))


### Refactoring

* move the Result type to core ([fec4cce](https://github.com/BlackDark/crunch-it/commit/fec4cce9ff8fb692441f0a9bf5ba974583c30455))
* **server:** drop a comment the function name already says ([653395f](https://github.com/BlackDark/crunch-it/commit/653395ffa144b252cfaa66ad15837e168f5a975f))
* **server:** name settled Runs for what they are and simplify endRun ([a9a3b8f](https://github.com/BlackDark/crunch-it/commit/a9a3b8fb1d0999d62678fcc2de77c92c7ed746c4))


### Documentation

* add agent instructions and skill config ([7619d34](https://github.com/BlackDark/crunch-it/commit/7619d3495ca5e75b6971d1de2a2f604a6a70553f))
* add backlog and PR-Agent fork prior art ([a4d9c46](https://github.com/BlackDark/crunch-it/commit/a4d9c4614f8d2e448e03561525ab5fcd55235791))
* add configuration and Pi Profile design ([2827ff5](https://github.com/BlackDark/crunch-it/commit/2827ff5ff45bd50418c0f6af238604f10b5fa76b))
* add data model sketch ([7fbd522](https://github.com/BlackDark/crunch-it/commit/7fbd522445da729077691209b15108b75dc2d0d6))
* add domain glossary ([3f4b2c4](https://github.com/BlackDark/crunch-it/commit/3f4b2c41a78215cd1401f1fdfb8a4af45e143780))
* add the MIT license, security policy and funding file ([306a135](https://github.com/BlackDark/crunch-it/commit/306a135d10feb8a4b6d6badb17eaae1f2222dcde))
* add the README ([b147959](https://github.com/BlackDark/crunch-it/commit/b14795910f186ad6bb97b1ce682639390893534d))
* align AGENTS.md with the agent-presets template ([7ad0b94](https://github.com/BlackDark/crunch-it/commit/7ad0b94facd5a79127d662fe482141c5c34ed005))
* apply eighth design review ([72aa6a2](https://github.com/BlackDark/crunch-it/commit/72aa6a28852d8dab02e360d12cf03727b0d2e4eb))
* apply fifth design review ([cf83dc1](https://github.com/BlackDark/crunch-it/commit/cf83dc16b0ad120ba11dafefc1cc1335312b4d13))
* apply fourth design review ([7f21a8a](https://github.com/BlackDark/crunch-it/commit/7f21a8a21853af97a2cadcf12233e48ed2281cea))
* apply GitLab CE findings to the publishing protocol and ADR 0002 ([6b8a046](https://github.com/BlackDark/crunch-it/commit/6b8a046ac97e87615702427a01f9367299a04f6b))
* apply ninth design review ([7cea7cf](https://github.com/BlackDark/crunch-it/commit/7cea7cf4ae203abf28e200acd66bbd73674cfac6))
* apply seventh design review ([43c3ac2](https://github.com/BlackDark/crunch-it/commit/43c3ac2b90117b27f8ecf7cc3bbfff1bd7eb3fb2))
* apply sixth design review ([b8f4f8b](https://github.com/BlackDark/crunch-it/commit/b8f4f8b1b8e90667f5e87173acd09a0f1583d16a))
* apply third design review ([e468da8](https://github.com/BlackDark/crunch-it/commit/e468da816910d76faef9daacc4abd98fc17152ec))
* close gaps found in the second design review ([36482f7](https://github.com/BlackDark/crunch-it/commit/36482f76303aeb8f735a46a35a714ffc4ae99985))
* describe config layers, the Context Ref setting and the review output keys ([ae35826](https://github.com/BlackDark/crunch-it/commit/ae3582661133513b95f2f9a26a8d5a0b63b85c57)), closes [#10](https://github.com/BlackDark/crunch-it/issues/10)
* describe ingress storage rules and webhook tests ([6f704f3](https://github.com/BlackDark/crunch-it/commit/6f704f30cac817f37fd88f0125d8aacf498c466e)), closes [#3](https://github.com/BlackDark/crunch-it/issues/3)
* describe model roles, the price table, model calls and the Status Comment cost ([94e8646](https://github.com/BlackDark/crunch-it/commit/94e8646f06df1875071840ea71a6f90d7e244239)), closes [#11](https://github.com/BlackDark/crunch-it/issues/11)
* describe onboarding, webhook signing and the GitLab test harness ([ef167d6](https://github.com/BlackDark/crunch-it/commit/ef167d60f4d7221a7a1a2ce8ddc697ca6b8e2ef4)), closes [#14](https://github.com/BlackDark/crunch-it/issues/14)
* describe publishing, its tests and the model settings ([a0e4353](https://github.com/BlackDark/crunch-it/commit/a0e4353e3f3f995a5223b05474c12b3b424edcd4)), closes [#7](https://github.com/BlackDark/crunch-it/issues/7)
* describe queue resilience behaviour and its tests ([8444e23](https://github.com/BlackDark/crunch-it/commit/8444e2321ee0f10997972a931b0b2c2c8d618021)), closes [#18](https://github.com/BlackDark/crunch-it/issues/18)
* describe reconciliation, reply markers and the crash tests ([790f0a8](https://github.com/BlackDark/crunch-it/commit/790f0a873e3267baac7bbf878888034de232e134)), closes [#19](https://github.com/BlackDark/crunch-it/issues/19)
* describe the engine protocol, its confinement and its tests ([21b9f26](https://github.com/BlackDark/crunch-it/commit/21b9f26a4aeba9a0a11eee02ff8f90ec47fbe0d9)), closes [#6](https://github.com/BlackDark/crunch-it/issues/6)
* describe the Pi Profile CLI, builder, worker unpack and web tool keys ([7abbb22](https://github.com/BlackDark/crunch-it/commit/7abbb223fc88f0aa234995a3f082315584c016f0)), closes [#12](https://github.com/BlackDark/crunch-it/issues/12)
* describe the repo cache settings, Run directory modes and git hardening ([b55ade6](https://github.com/BlackDark/crunch-it/commit/b55ade68ca358339aa59701e25cb863402e2ff38)), closes [#5](https://github.com/BlackDark/crunch-it/issues/5)
* describe the runner supervisor, its settings and the isolation tests ([8a0afc7](https://github.com/BlackDark/crunch-it/commit/8a0afc7a5fda0c5838c2c79b3a64c6834bcb777e)), closes [#17](https://github.com/BlackDark/crunch-it/issues/17)
* describe the Verdict policy, approval and budgets ([d0d94e1](https://github.com/BlackDark/crunch-it/commit/d0d94e12f6879df9c230acb5529adc5fe69b7a24)), closes [#13](https://github.com/BlackDark/crunch-it/issues/13)
* describe thread replies, commands and their tests ([f233cf1](https://github.com/BlackDark/crunch-it/commit/f233cf19d84238a36bb3a186031e6cb4f482c76c)), closes [#9](https://github.com/BlackDark/crunch-it/issues/9)
* harden the design after an independent review ([7ade43f](https://github.com/BlackDark/crunch-it/commit/7ade43fa8e67a19502bf7c6bc153d1f6cac7ae57))
* name the project crunch-it ([5e62b1e](https://github.com/BlackDark/crunch-it/commit/5e62b1eebc203dd0218a1352958cf79f1747cf56))
* note submodule and LFS export as deferred ([4fdc307](https://github.com/BlackDark/crunch-it/commit/4fdc307d62bfb2c7d20466e76b74ad2469b2c7fe))
* **pi-profile:** record the pi SDK spike results ([7c9477e](https://github.com/BlackDark/crunch-it/commit/7c9477e6c7ef6aad6b285604e5a4528ba59b2068)), closes [#16](https://github.com/BlackDark/crunch-it/issues/16)
* point links at the renamed crunch-it repo ([42ec6d5](https://github.com/BlackDark/crunch-it/commit/42ec6d5efdc6bcea953046a8ffbe4ac8073ed630))
* record coalescing windows, lease timings and scheduling tests ([b22923c](https://github.com/BlackDark/crunch-it/commit/b22923ceb6a7dd9b8f1ffee7ebb45f2c26e124e5)), closes [#4](https://github.com/BlackDark/crunch-it/issues/4)
* record first architecture decisions ([8fbc59b](https://github.com/BlackDark/crunch-it/commit/8fbc59b1ea94189f313898326d802566b9a1fe7f))
* record GitLab CE behaviour for the publishing protocol ([be28b35](https://github.com/BlackDark/crunch-it/commit/be28b3588c2469ce46b3b46972e102c0ab9e13f2)), closes [#15](https://github.com/BlackDark/crunch-it/issues/15)
* record Premium answers for the merge block, approval rules and reviewers ([46dfcee](https://github.com/BlackDark/crunch-it/commit/46dfceee30a5985d95a0e79c0084425cebf1fca1)), closes [#15](https://github.com/BlackDark/crunch-it/issues/15)
* record run execution options, testing approach and fix proposals ([6daa72d](https://github.com/BlackDark/crunch-it/commit/6daa72d1fef74f224c56e0cff08a9c41ad66155e))
