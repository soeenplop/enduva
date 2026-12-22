# Settings parity (#696)

Ship new account settings on web and iPhone together. Keep OS permissions and device switches on their device. Show their last reported state elsewhere.

| Setting | Web | iPhone | API under `/v1` |
| --- | --- | --- | --- |
| Name, birth date, sex, height and goals | Profile | Profile → Edit | `/me`, height gated by health consent |
| Language and time zone | Profile | Profile → Edit | `/me` |
| Week start | Profile and plan calendar | Profile → Edit and plan calendar | `/me`, `/summaries/weekly` |
| Weight and weight units | Nutrition and Profile | Nutrition and Profile | `/body-metrics`, `/me` |
| Load model, training thresholds and HR zones | Profile | Profile | `/me`, `/me/thresholds` |
| Food country and preferred retailers | Profile | Profile | `/me` |
| Health, AI nutrition and AI coach consent | Profile | Profile | `/me/consents` |
| Nutrition goal, pace, kcal adjustment, protein and fat | Nutrition → Goal | Profile → Nutrition goal | `/nutrition/goal` |
| Estimated activity or measured active kcal, credited percentage and averaging days | Nutrition → Goal | Profile → Nutrition goal | `/nutrition/goal` |
| Medication periods, dose, frequency and calorie adjustment | Nutrition → Goal | Profile → Medication periods | `/nutrition/medications` |
| Water entries and daily target | Diary and Profile | Diary and Profile | `/diary/water`, `/me` |
| Location privacy zones | Profile | Profile | `/privacy-zones` |
| Hevy connection, webhook and routine import | Profile | Profile | `/integrations/hevy` |
| Request and download export | Profile | Profile | `/me/export`, `/me/export/download` |
| Delete account | Profile | Profile | `/me` |
| Plan focus, experience, sports, start, weeks, days, hours and goal | Plan creation | Plan creation | `/plans`, `/ai/plan-generations` |
| Move and skip planned sessions | Plan calendar | Plan calendar | `/planned-sessions` |
| Apple Watch registration | Profile, connection status | Profile, link on device | `/devices` |
| Apple Health request and WorkoutKit scheduling switch | Profile, last report or unknown | Local controls | `/me` via `appleStatus` |

Week start uses ISO weekdays 1–7. Weekly summaries and the plan calendar share this preference. Body weight can be entered in kilograms or pounds and is stored in kilograms. Height, nutrition pace and water have explicit fixed units. Zero disables the water target.

The goal adjustment comes from pace (7,700 kcal per kilogram divided by seven days), with a negative sign for loss. The measured activity credit is a separate 0–100% choice in ten-point steps over one to seven days. The target breakdown includes the server's safety floor and medication adjustment.

The iPhone reports the latest device state only when it differs from the profile. A permission request cannot establish Apple Health read access. The report represents one phone and can be stale while offline. Profile writes use the account-bound ETag. Goal, period and zone editors re-read the selected record before overwriting or deleting it on iPhone. Their APIs retain last-write-wins semantics for simultaneous writes.
