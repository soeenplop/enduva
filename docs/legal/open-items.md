# Legal texts: open items

The legal pages on the landing site (imprint, privacy policy, terms of use, AI and medical disclaimer) were approved by
the owner on [#279](https://github.com/soeenplop/enduva/pull/279) (G1.1, [#29](https://github.com/soeenplop/enduva/issues/29))
and are published without a draft notice. The texts live in
[`apps/landing/src/legal`](../../apps/landing/src/legal), German first, English as a translation.

Each open item stays in the source as a `{ todo: '…' }` entry next to the text it belongs to. The page never renders it
(`visibleBlocks` in [`types.ts`](../../apps/landing/src/legal/types.ts)): it simply leaves out what isn't built or decided
yet. The unit test (`apps/landing/test/legal.test.ts`) and the static check (`scripts/check-static.mjs`) fail if an open
item reaches a page.

Legal texts are owner-only decisions (W12). Closing an item means: the owner decides or the feature ships, the text is
updated in **both** locales, the `todo` entry is removed, and this list is updated in the same PR.

## Before G1

| Page | Item | Tracking |
| --- | --- | --- |
| Imprint | Contact form as the second quick contact channel (§ 5 DDG) must be live, then linked under "Contact" | [#281](https://github.com/soeenplop/enduva/issues/281) |
| Privacy §8 | Keep consent records for the account lifetime plus 3 years after deletion (regular limitation period). Today they are deleted with the account, and the page says so | [#282](https://github.com/soeenplop/enduva/issues/282) |
| Privacy §4.5, §8 | After a health-data consent withdrawal: block any further processing and delete the health data after 30 days unless the user consents again. Today stored data stays until the user removes it or deletes the account | [#212](https://github.com/soeenplop/enduva/issues/212) |
| Privacy §4.7 | Privacy event log outside the main database, and re-applying it after a restore from backups | G1.3, G1.4 |
| Privacy §8 | Backups (Supabase from G1, own encrypted backups at Hetzner, Nuremberg/Falkenstein): period, and how deletions are handled on a restore. Add the backup storage to the recipients (§6) | G1.4, 5.2 |
| Privacy §4.1 | Which fields the reverse proxy (Traefik in Dokploy) logs and whether IP addresses are truncated (retention: 7 days, already stated) | Owner |
| Privacy §7 | Transfer basis for Supabase and Resend (EU–US Data Privacy Framework or standard contractual clauses) and whether access from the USA is possible | Owner |
| Privacy §4.4 | Whether more profile fields (date of birth, sex, the "weight loss" goal) count as health data | G1.5 |

## When the feature ships

| Page | Item | Tracking |
| --- | --- | --- |
| Privacy §2 (and §3) | Describe planned features once live: workouts and the Apple Health import, FIT/GPX import, sync with a device list and offline storage, food diary, maps, public share links, profile picture | 1.3a, 1.7, 1.10, … |
| Privacy §4.6, §6 | AI provider (planned: OpenAI), data sent per feature, data processing agreement, provider retention, region, transfer basis, no training on user data, deletion period for meal photos | 1.8 |
| Disclaimer | Align the AI section with the actual features | 1.8 |

## Content drift to check

Since the texts were approved, `main` has gained web activity pages (1.5a–d) and the iOS sync store and outbox (1.0b).
The privacy policy still says that the only health data is the height and that there is no offline storage. The
owner should review §2, §3 and §5 once activities hold real data.
