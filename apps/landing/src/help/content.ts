// The help pages (task 5.5): how Enduva works today, in German and English. Every statement describes a feature that
// is built; update this file together with the feature. Both versions must keep the same sections and block shapes
// (test/help.test.ts). Legal statements belong in the legal pages (owner-only), so this text links to them instead.
import type { HelpTexts } from './types';

const app = 'https://app.enduva.de';

export const help: HelpTexts = {
  de: {
    lead: 'Wie du Enduva einrichtest und nutzt: Training, Ernährung, KI-Funktionen und deine Daten.',
    description:
      'Hilfe zu Enduva: Konto und Einwilligungen, Apple Health, Hevy und Apple Watch, Training, Ernährung, KI-Funktionen, Datenexport und häufige Fragen.',
    sections: [
      {
        id: 'getting-started',
        title: 'Erste Schritte',
        blocks: [
          { h3: 'Konto' },
          {
            p: [
              'Du meldest dich in der ',
              { text: 'Web-App', href: app },
              ' oder in der iPhone-App an: mit E-Mail und Passwort, mit einem Anmeldelink per E-Mail, mit Google oder mit Apple. Enduva ist noch in einer geschlossenen Testphase; neue Konten können erst später angelegt werden.',
            ],
          },
          'Nach der ersten Anmeldung führt dich eine kurze Einrichtung durch deine Einwilligungen, deine Körperdaten und die optionalen KI-Funktionen. Alles davon kannst du überspringen und später im Profil ändern.',
          { h3: 'Einwilligungen' },
          'Jede Einwilligung ist eine eigene Entscheidung. Du gibst oder widerrufst sie jederzeit im Profil unter „Datenschutz & Einwilligungen“.',
          {
            list: [
              'Verarbeitung deiner Gesundheitsdaten: nötig für fast alles, was Enduva speichert, also Aktivitäten, Krafttrainings, Körperdaten, Tagebuch, Ziele und Pläne. Ohne sie werden diese Daten ausgeblendet und keine neuen gespeichert.',
              'KI-Erkennung von Mahlzeiten: Mahlzeiten per Foto oder Beschreibung erfassen, Nährwerttabellen per Foto ablesen und Namensvorschläge für Gerichte. Mit ihr berücksichtigt der Coach auch deine Ernährung.',
              'KI-Trainingsanalyse und Coach: Analysen deiner Aktivitäten, die Gesamtanalyse, KI-Trainingspläne und -Routinen, der Coach und die Begründung bei der Anpassung deines Plans.',
            ],
          },
          'Datenexport und Kontolöschung funktionieren immer, auch nach einem Widerruf.',
          { h3: 'Apple Health verbinden' },
          'In der iPhone-App tippst du auf „Apple Health verbinden“ (im Profil unter „Geräte“ oder im Tab Training). iOS fragt dann, welche Daten Enduva lesen darf. Enduva liest Ausdauertrainings mit GPS-Route, Herzfrequenz, Splits und Schwimmbahnen, dazu VO2max, Gewicht und den Energieverbrauch für deine Kalorienziele. Neue Trainings kommen automatisch, wenn du die App öffnest, und im Hintergrund, wenn iOS es zulässt.',
          {
            p: [
              'Ohne iPhone kannst du in der Web-App FIT-, GPX- und TCX-Dateien bis 16 MB hochladen (',
              { text: 'Ausdauer → FIT / GPX / TCX hochladen', href: `${app}/endurance/upload` },
              '). Doppelte Trainings erkennt Enduva automatisch.',
            ],
          },
          { h3: 'Hevy verbinden' },
          {
            p: [
              'Deine Krafttrainings aus Hevy importierst du im ',
              { text: 'Profil der Web-App', href: `${app}/profile` },
              '. Du brauchst einen API-Schlüssel aus Hevy Pro (in Hevy unter Einstellungen → Developer). Enduva prüft den Schlüssel und speichert ihn verschlüsselt. Ohne Webhook fragt Enduva alle paar Stunden bei Hevy nach; mit dem Webhook, den du in Hevy einträgst, kommen neue Trainings sofort. Deine Routinen kannst du dort ebenfalls übernehmen. Trennst du Hevy, bleiben importierte Trainings erhalten.',
            ],
          },
          { h3: 'iPhone und Apple Watch' },
          'Die iPhone-App bietet Tagesübersicht, Training, Ernährung, Coach und Profil, viele Funktionen auch offline. Dazu kommen Widgets für deine Ernährung und eine Live-Aktivität für ein laufendes Krafttraining.',
          'Für die Apple Watch tippst du im Profil der iPhone-App auf „Apple Watch verbinden“ und öffnest Enduva auf der Watch innerhalb von zwei Minuten. Auf der Watch startest du ein Krafttraining aus deinen Routinen, auch ohne iPhone in der Nähe. Die Watch misst dabei die Herzfrequenz und speichert das Training in Apple Health.',
        ],
      },
      {
        id: 'training',
        title: 'Training',
        blocks: [
          { h3: 'Tagesübersicht' },
          'Die Startseite zeigt deine Form, die Wochenziele, die heutige Einheit aus deinem Plan, deine Ernährungsbilanz und die letzten Einheiten.',
          { h3: 'Aktivitäten' },
          'Unter „Ausdauer“ findest du deine Aktivitäten als Liste oder Kalender, filterbar nach Sportart und Zeitraum. Eine Aktivität zeigt Karte, Diagramme für Tempo, Herzfrequenz und Höhe, Splits oder Runden, Herzfrequenzzonen und Bestwerte. Du kannst Titel, Sportart, gefühlte Anstrengung (RPE 1–10) und eine private Notiz ändern oder die Aktivität löschen.',
          'Über „Teilen“ erstellst du einen öffentlichen Link. Route und Herzfrequenz sind dabei standardmäßig ausgeblendet; mit Privatzonen (zum Beispiel um dein Zuhause) entfernst du Punkte aus geteilten Routen. Einen Link kannst du jederzeit widerrufen.',
          { h3: 'Krafttraining' },
          'Unter „Kraft“ findest du die Übungsbibliothek und deine eigenen Übungen, Routinen in Ordnern und deine Trainings. Ein Training startest du leer oder aus einer Routine, im Web, auf dem iPhone oder auf der Watch. Pro Übung siehst du Bestwerte und den Verlauf; das geschätzte 1RM nutzt die Epley-Formel für Sätze mit 1–12 Wiederholungen, Aufwärmsätze zählen nicht. „Steigerung vorschlagen“ übernimmt Werte aus deinen letzten Trainings in eine Routine.',
          { h3: 'Trainingsbelastung und Form' },
          'Jede Einheit bekommt eine Belastung in TSS-Punkten (eine Stunde an der Schwelle entspricht 100). Enduva nimmt dafür die beste verfügbare Grundlage: Herzfrequenz, Lauf- oder Schwimmtempo oder deine gefühlte Anstrengung (RPE). Daraus entstehen drei Kurven:',
          {
            list: [
              'Fitness (CTL): deine durchschnittliche Belastung der letzten etwa sechs Wochen. Sie steigt langsam, wenn du regelmäßig trainierst.',
              'Ermüdung (ATL): deine durchschnittliche Belastung der letzten etwa sieben Tage. Sie reagiert schnell auf harte Tage.',
              'Form (TSB): Fitness minus Ermüdung. Über +5 gilt sie als frisch, unter −10 als ermüdet, dazwischen als ausgeglichen.',
            ],
          },
          'Fehlen dir eigene Schwellenwerte, schätzt Enduva sie aus deinem Alter oder deinen Einheiten und zeigt das an. Die Werte sind Schätzungen, keine Diagnose.',
          { h3: 'Trainingspläne' },
          'Unter „Wochenplan“ siehst du deine geplanten Einheiten Woche für Woche. Du kannst eine Einheit verschieben oder auslassen. Einen Plan erstellst du mit der KI aus Schwerpunkt, Sportarten, Startdatum, Wochen, Trainingstagen und Stunden pro Woche; du prüfst ihn, bevor du ihn behältst. Der Coach kann deinen Plan ebenfalls erstellen oder ändern.',
          { h3: 'Wöchentliche Anpassung' },
          'Ab der zweiten Planwoche prüft Enduva zu Beginn jeder Woche (früh am Morgen deiner Zeitzone) die vergangene Woche: wie viel du geschafft hast, wie hart sich die Einheiten angefühlt haben und wie deine Form ist. Hast du viel verpasst, waren die Einheiten sehr hart oder ist deine Form deutlich im Minus, wird die neue Woche leichter, mit kürzeren oder ruhigeren Einheiten. Die Anpassung erhöht nie den Umfang und geht nie unter die Hälfte des geplanten Umfangs. Was sich geändert hat und warum, steht im Plan unter „Diese Woche wurde entlastet“. Mit der Einwilligung „KI-Trainingsanalyse und Coach“ formuliert die KI die Änderungen innerhalb dieser Grenzen; sonst gelten die festen Regeln.',
          { h3: 'Geplante Einheiten auf der Apple Watch' },
          'Im Profil der iPhone-App schaltest du „Geplante Workouts an die Apple Watch senden“ ein. Deine geplanten Ausdauereinheiten der nächsten 14 Tage erscheinen dann in der Trainings-App der Watch. Verschiebst oder überspringst du eine Einheit, aktualisiert Enduva sie dort. Sportarten, die die Trainings-App nicht kennt, werden nicht gesendet.',
          { h3: 'Wochenrückblick' },
          'Der Wochenrückblick fasst eine Woche zusammen: erledigte und geplante Einheiten, Zeit, Distanz, Belastung und Anstrengung, dazu deine Ernährung im Vergleich zu deinen Zielen. Oben steht, was auffiel, zum Beispiel ein komplett erledigter Plan oder zu wenig Protein.',
        ],
      },
      {
        id: 'nutrition',
        title: 'Ernährung',
        blocks: [
          { h3: 'Tagebuch' },
          'Das Tagebuch hat vier Mahlzeiten: Frühstück, Mittagessen, Abendessen und Snacks. Oben siehst du die Tagessummen im Vergleich zu deinen Zielen. Mit den Pfeilen wechselst du den Tag.',
          { h3: 'Lebensmittel hinzufügen' },
          {
            list: [
              'Suche: nach Name oder Marke, auf Deutsch oder Englisch. Die Daten kommen aus dem Bundeslebensmittelschlüssel und aus Open Food Facts.',
              'Barcode: auf dem iPhone mit der Kamera scannen, im Web die Nummer eingeben. Kennt Open Food Facts das Produkt nicht, legst du es mit den Werten von der Packung selbst an.',
              'Portionen: Gramm, Milliliter oder die Portionen des Lebensmittels, etwa „1 Scheibe“. Kennt Enduva die Packungsgröße, trägst du mit „Gesamt“ die ganze Packung, Dose oder das ganze Glas mit einem Tipp ein.',
              'Schneller: zuletzt erfasste Lebensmittel, Favoriten, eigene Lebensmittel und „Schnell eintragen“ für Kalorien und Makros ohne Lebensmittel.',
            ],
          },
          'Eigene Lebensmittel legst du unter „Eigene Lebensmittel“ an. Mit der KI-Einwilligung füllst du die Werte aus einem Foto der Nährwerttabelle aus; prüfe sie vor dem Speichern.',
          { h3: 'Rezepte und Gerichte' },
          'Ein Rezept ist eine Zutatenliste. „Kochen“ macht daraus ein Gericht: Du trägst deine Portion ein, der Rest bleibt als Rest übrig und kann später eingetragen werden. Für etwas ohne Rezept gibt es „Gericht ohne Rezept“.',
          'Hast du mehrere Lebensmittel einzeln erfasst, wählst du im Tagebuch „Zu Gericht zusammenfassen“ und mindestens zwei Einträge. Sie werden zu einem Gericht; die Tagessummen bleiben gleich. Den Namen schlägt mit deiner KI-Einwilligung die KI vor, sonst entsteht er aus den ersten Lebensmitteln.',
          { h3: 'Wasser und Gewicht' },
          'Wasser trägst du im Tagebuch mit festen Mengen oder einer eigenen Menge ein und kannst die letzte Menge wieder entfernen. Dein Gewicht erfasst du unter „Gewicht“ oder übernimmst es aus Apple Health; Enduva zeigt dazu einen geglätteten Trend.',
          { h3: 'Ziel und Kalorienziel' },
          'Unter „Ziel“ wählst du abnehmen, halten oder zunehmen, dein Tempo und wie Enduva deine Aktivität berücksichtigt. Unter „Wie wird dieses Ziel berechnet?“ siehst du jeden Schritt:',
          {
            list: [
              'Grundumsatz: nach Mifflin-St Jeor aus Gewicht, Größe, Alter und Geschlecht. Liefert Apple Health vollständige Tage mit Ruheenergie, nimmt Enduva stattdessen deren Durchschnitt der letzten sieben Tage.',
              'Aktivität: entweder geschätzt über deinen Aktivitätsfaktor (dann ändern Trainings das Ziel nicht) oder gemessen mit den aktiven Kalorien aus Apple Health. Davon zählt ein Anteil, standardmäßig 70 %, weil Uhren eher zu viel messen; auf Wunsch als Durchschnitt mehrerer Tage.',
              'Gewichtsziel: 7.700 kcal pro Kilogramm, verteilt auf die Woche.',
              'Untergrenze: Das Ziel liegt nie unter deinem Grundumsatz und nie unter 1.500 kcal bei Männern oder 1.200 kcal sonst.',
              'Makros: standardmäßig 1,8 g Protein pro Kilogramm und 30 % der Kalorien aus Fett, der Rest aus Kohlenhydraten.',
            ],
          },
          'Das sind Schätzungen für die Bevölkerung; für dich können sie um etwa 10 % abweichen.',
          { h3: 'Medikamente' },
          'Unter „Ziel“ kannst du Medikamente wie GLP-1-Präparate mit Wirkstoff, Dosis und Zeitraum festhalten. Du entscheidest selbst, ob und wie stark sie dein Kalorienziel ändern: gar nicht, um feste kcal oder um einen Prozentsatz. Enduva gibt keine Empfehlung dazu; sprich über Dosis und Ernährung mit deiner Ärztin oder deinem Arzt.',
        ],
      },
      {
        id: 'ai',
        title: 'KI-Funktionen',
        blocks: [
          'Alle KI-Funktionen sind optional und brauchen neben der Gesundheitsdaten-Einwilligung ihre eigene Einwilligung. Es wird nur gesendet, was für die jeweilige Anfrage nötig ist. Pro Tag gibt es ein Kontingent an KI-Anfragen.',
          {
            list: [
              'Mit „KI-Erkennung von Mahlzeiten“: Mahlzeit per Foto oder Beschreibung erkennen (du prüfst jede Position, bevor etwas gespeichert wird), Nährwerttabellen ablesen und Namen für Gerichte vorschlagen.',
              'Mit „KI-Trainingsanalyse und Coach“: kurze Analyse einer Aktivität, Gesamtanalyse von Training, Belastung, Ernährung und Körper, Trainingspläne und Kraftroutinen erstellen und die Begründung der wöchentlichen Planänderung.',
              'Der Coach beantwortet Fragen und kann auf deinen Wunsch Pläne, Aktivitäten, Trainings, Routinen, Rezepte, Gerichte und Tagebucheinträge anlegen oder ändern. Jede Änderung zeigt er als Karte, die du rückgängig machen kannst. Deine Ernährung kennt er nur mit beiden KI-Einwilligungen.',
            ],
          },
          {
            p: [
              'KI-Antworten können falsch sein und sind keine medizinische Beratung. Enduva stellt keine Diagnosen und empfiehlt keine Behandlungen. Mehr dazu im ',
              { text: 'KI- und Medizin-Hinweis', page: '/disclaimer/' },
              '.',
            ],
          },
        ],
      },
      {
        id: 'privacy',
        title: 'Datenschutz und deine Daten',
        blocks: [
          {
            p: [
              'Im ',
              { text: 'Profil der Web-App', href: `${app}/profile` },
              ' forderst du einen Datenexport an: eine ZIP-Datei mit deinen Daten als JSON und den Dateien, die du hochgeladen hast. Die iPhone-App verweist dafür auf die Web-App.',
            ],
          },
          'Dein Konto löschst du im Profil, im Web oder auf dem iPhone. Dabei werden dein Konto und alle deine Daten endgültig gelöscht, und du wirst auf allen Geräten abgemeldet. Meldest du dich mit Apple an, bestätigst du die Löschung vorher bei Apple.',
          {
            p: [
              'Welche Dienste deine Daten wo verarbeiten, wie lange Daten gespeichert werden und welche Rechte du hast, steht in der ',
              { text: 'Datenschutzerklärung', page: '/privacy/' },
              '. Die Datenquellen und ihre Lizenzen findest du unter ',
              { text: 'Datenquellen', page: '/data-sources/' },
              '.',
            ],
          },
        ],
      },
      {
        id: 'faq',
        title: 'Häufige Fragen',
        blocks: [
          {
            question: 'Meine Trainings aus Apple Health erscheinen nicht.',
            answer: [
              'Prüfe zuerst, ob die Einwilligung zur Verarbeitung von Gesundheitsdaten erteilt ist. iOS meldet Enduva nicht, ob du das Lesen erlaubt hast: Schau unter Einstellungen → Datenschutz & Sicherheit → Health → Enduva nach. Öffne danach die App oder tippe im Tab Training auf „Jetzt importieren“.',
            ],
          },
          {
            question: 'Bei einer Aktivität fehlt die Route.',
            answer: [
              'Apple Health synchronisiert GPS-Routen manchmal später als das Training. Enduva ergänzt die Route dann automatisch. Indoor- und Beckenschwimm-Trainings haben keine Route.',
            ],
          },
          {
            question: 'Hevy synchronisiert nicht.',
            answer: [
              'Im Profil der Web-App steht der Status. Akzeptiert Hevy deinen Schlüssel nicht mehr, verbinde dich mit einem neuen. Ohne Gesundheitsdaten-Einwilligung wird nichts übertragen. Bei einem vorübergehenden Fehler versucht Enduva es automatisch erneut.',
            ],
          },
          {
            question: 'Funktioniert Enduva offline?',
            answer: [
              'Die iPhone-App ja, zum großen Teil: Tagebucheinträge, Gewicht, Krafttrainings und Änderungen an Aktivitäten werden auf dem Gerät gespeichert und gesendet, sobald du wieder online bist. Eine Mahlzeit per Foto wird dann erkannt. Die Suche im Katalog und Barcodes brauchen eine Verbindung; Favoriten, zuletzt erfasste und eigene Lebensmittel gehen offline. Die Watch zeichnet Krafttrainings ohne iPhone auf. In der Web-App bleibt ein laufendes Krafttraining im Browser, bis du es beendest; alles andere braucht eine Verbindung.',
            ],
          },
          {
            question: 'Warum ist meine Belastung leer oder geschätzt?',
            answer: [
              'Eine Einheit bekommt erst eine Belastung, wenn sie Herzfrequenz, Tempo oder eine RPE hat. Trage bei Einheiten ohne Sensordaten eine gefühlte Anstrengung ein. Ohne eigene Schwellenwerte schätzt Enduva sie.',
            ],
          },
          {
            question: 'Warum fehlt mein Kalorienziel?',
            answer: [
              'Enduva braucht dein Ziel, ein Gewicht und im Profil dein Geburtsdatum und deine Größe. Was noch fehlt, steht im Tagebuch.',
            ],
          },
          {
            question: 'Ich habe eine andere Frage.',
            answer: ['Schreib uns über das ', { text: 'Kontaktformular', page: '/contact/' }, '.'],
          },
        ],
      },
    ],
  },
  en: {
    lead: 'How to set up and use Enduva: training, nutrition, AI features and your data.',
    description:
      'Help for Enduva: account and consents, Apple Health, Hevy and Apple Watch, training, nutrition, AI features, data export and common questions.',
    sections: [
      {
        id: 'getting-started',
        title: 'Getting started',
        blocks: [
          { h3: 'Account' },
          {
            p: [
              'You sign in in the ',
              { text: 'web app', href: app },
              ' or in the iPhone app: with email and password, with a sign-in link by email, with Google or with Apple. Enduva is still in a closed test phase, so new accounts can only be created later.',
            ],
          },
          'After your first sign-in, a short setup takes you through your consents, your body data and the optional AI features. You can skip all of it and change it later in your profile.',
          { h3: 'Consents' },
          'Each consent is a separate decision. You give or withdraw it at any time in your profile under “Privacy & consents”.',
          {
            list: [
              'Processing of your health data: needed for almost everything Enduva stores, such as activities, strength workouts, body data, diary, goals and plans. Without it, this data is hidden and nothing new is stored.',
              'AI meal recognition: logging meals with a photo or a description, reading nutrition labels from a photo and name suggestions for dishes. With it, the coach also considers your nutrition.',
              'AI training analysis and coach: analyses of your activities, the overall analysis, AI training plans and routines, the coach and the explanation when your plan is adapted.',
            ],
          },
          'Data export and account deletion always work, also after you withdraw a consent.',
          { h3: 'Connect Apple Health' },
          'In the iPhone app, tap “Connect Apple Health” (in your profile under “Devices” or in the Training tab). iOS then asks which data Enduva may read. Enduva reads endurance workouts with GPS route, heart rate, splits and swim laps, as well as VO2max, weight and the energy expenditure for your calorie targets. New workouts arrive on their own when you open the app, and in the background when iOS allows it.',
          {
            p: [
              'Without an iPhone, you can upload FIT, GPX and TCX files of up to 16 MB in the web app (',
              { text: 'Endurance → Upload FIT / GPX / TCX', href: `${app}/endurance/upload` },
              '). Enduva detects duplicate workouts on its own.',
            ],
          },
          { h3: 'Connect Hevy' },
          {
            p: [
              'You import your strength workouts from Hevy in the ',
              { text: 'web app’s profile', href: `${app}/profile` },
              '. You need an API key from Hevy Pro (in Hevy under Settings → Developer). Enduva checks the key and stores it encrypted. Without the webhook, Enduva checks Hevy every few hours; with the webhook you enter in Hevy, new workouts arrive right away. You can copy your routines there too. If you disconnect Hevy, imported workouts stay.',
            ],
          },
          { h3: 'iPhone and Apple Watch' },
          'The iPhone app has the daily overview, training, nutrition, the coach and your profile, and many features also work offline. It adds widgets for your nutrition and a Live Activity for a strength workout in progress.',
          'For the Apple Watch, tap “Connect Apple Watch” in the iPhone app’s profile and open Enduva on the Watch within two minutes. On the Watch, you start a strength workout from your routines, even without your iPhone nearby. The Watch records your heart rate and saves the workout to Apple Health.',
        ],
      },
      {
        id: 'training',
        title: 'Training',
        blocks: [
          { h3: 'Daily overview' },
          'The start page shows your form, your weekly goals, today’s session from your plan, your nutrition balance and your recent sessions.',
          { h3: 'Activities' },
          'Under “Endurance” you find your activities as a list or calendar, filtered by sport and date range. An activity shows the map, charts for pace, heart rate and elevation, splits or laps, heart rate zones and records. You can change its title, sport, perceived exertion (RPE 1–10) and a private note, or delete it.',
          'With “Share” you create a public link. The route and heart rate are hidden by default; privacy zones (for example around your home) remove points from shared routes. You can revoke a link at any time.',
          { h3: 'Strength training' },
          'Under “Strength” you find the exercise library and your own exercises, routines in folders and your workouts. You start a workout empty or from a routine, on the web, on your iPhone or on your Watch. Each exercise shows its records and progress; the estimated 1RM uses the Epley formula on sets of 1–12 reps, and warm-up sets don’t count. “Suggest progression” fills a routine with values from your last workouts.',
          { h3: 'Training load and form' },
          'Each session gets a load in TSS points (one hour at threshold is 100). Enduva uses the best basis available: heart rate, running or swim pace, or your perceived exertion (RPE). This gives three curves:',
          {
            list: [
              'Fitness (CTL): your average load over roughly the last six weeks. It rises slowly when you train regularly.',
              'Fatigue (ATL): your average load over roughly the last seven days. It reacts quickly to hard days.',
              'Form (TSB): fitness minus fatigue. Above +5 it counts as fresh, below −10 as fatigued, and in between as balanced.',
            ],
          },
          'If you haven’t set your own thresholds, Enduva estimates them from your age or your sessions and says so. The values are estimates, not a diagnosis.',
          { h3: 'Training plans' },
          'Under “Week plan” you see your planned sessions week by week. You can move or skip a session. You create a plan with the AI from a focus, sports, start date, weeks, training days and hours per week, and check it before you keep it. The coach can also create or change your plan.',
          { h3: 'Weekly adaptation' },
          'From a plan’s second week on, Enduva looks at the past week at the start of each week (early in the morning in your time zone): how much you completed, how hard the sessions felt and how your form is. If you missed a lot, the sessions felt very hard or your form is well below zero, the new week gets lighter, with shorter or easier sessions. The adaptation never adds volume and never goes below half of the planned volume. What changed and why is shown in the plan under “This week was eased”. With the consent “AI training analysis and coach”, the AI writes the changes within these limits; otherwise the fixed rules apply.',
          { h3: 'Planned sessions on the Apple Watch' },
          'In the iPhone app’s profile, turn on “Send planned workouts to Apple Watch”. Your planned endurance sessions for the next 14 days then appear in the Workout app on your Watch. If you move or skip a session, Enduva updates it there. Sports the Workout app doesn’t support aren’t sent.',
          { h3: 'Weekly review' },
          'The weekly review sums up one week: completed and planned sessions, time, distance, load and exertion, plus your nutrition compared with your targets. At the top it lists what stood out, for example a fully completed plan or too little protein.',
        ],
      },
      {
        id: 'nutrition',
        title: 'Nutrition',
        blocks: [
          { h3: 'Diary' },
          'The diary has four meals: breakfast, lunch, dinner and snacks. At the top you see the day’s totals compared with your targets. Use the arrows to change the day.',
          { h3: 'Adding foods' },
          {
            list: [
              'Search: by name or brand, in German or English. The data comes from the German food database BLS and from Open Food Facts.',
              'Barcode: scan it with the camera on your iPhone, or enter the number on the web. If Open Food Facts doesn’t know the product, you create it yourself with the values from the package.',
              'Portions: grams, millilitres or the food’s servings, such as “1 slice”. If Enduva knows the package size, “Whole package” logs the whole package, can or jar in one tap.',
              'Faster: recently logged foods, favourites, your own foods and “Quick add” for calories and macros without a food.',
            ],
          },
          'You create your own foods under “My foods”. With the AI consent, you fill in the values from a photo of the nutrition label; check them before saving.',
          { h3: 'Recipes and dishes' },
          'A recipe is a list of ingredients. “Cook” turns it into a dish: you log your portion, and the rest stays as a leftover you can log later. For something without a recipe there is “Dish without a recipe”.',
          'If you logged several foods one by one, choose “Combine into dish” in the diary and select at least two entries. They become one dish, and the day’s totals stay the same. With your AI consent the AI suggests the name; otherwise it comes from the first foods.',
          { h3: 'Water and weight' },
          'You log water in the diary with set amounts or your own amount, and you can remove the last amount again. You log your weight under “Weight” or take it from Apple Health; Enduva shows a smoothed trend with it.',
          { h3: 'Goal and calorie target' },
          'Under “Goal” you choose to lose, maintain or gain weight, your pace and how Enduva counts your activity. “How is this target calculated?” shows every step:',
          {
            list: [
              'Basal metabolic rate: Mifflin–St Jeor from weight, height, age and sex. If Apple Health has complete days of resting energy, Enduva uses their average over the last seven days instead.',
              'Activity: either estimated with your activity factor (then workouts don’t change the target) or measured with the active calories from Apple Health. A share of them counts, 70 % by default, because watches tend to overestimate; optionally as an average over several days.',
              'Weight goal: 7,700 kcal per kilogram, spread over the week.',
              'Minimum: the target never goes below your basal metabolic rate, and never below 1,500 kcal for men or 1,200 kcal otherwise.',
              'Macros: by default 1.8 g protein per kilogram and 30 % of calories from fat, the rest from carbohydrate.',
            ],
          },
          'These are population estimates; for you they can be off by about 10 %.',
          { h3: 'Medication' },
          'Under “Goal” you can record medication such as GLP-1 drugs with the substance, dose and period. You decide whether and how much it changes your calorie target: not at all, by fixed kcal or by a percentage. Enduva gives no recommendation on this; talk to your doctor about doses and how much to eat.',
        ],
      },
      {
        id: 'ai',
        title: 'AI features',
        blocks: [
          'All AI features are optional and need their own consent in addition to the health data consent. Only what each request needs is sent. There is a daily quota of AI requests.',
          {
            list: [
              'With “AI meal recognition”: recognising a meal from a photo or a description (you check every item before anything is saved), reading nutrition labels and suggesting names for dishes.',
              'With “AI training analysis and coach”: a short analysis of an activity, the overall analysis of training, load, nutrition and body, creating training plans and strength routines, and the explanation of the weekly plan change.',
              'The coach answers questions and, if you ask, creates or changes plans, activities, workouts, routines, recipes, dishes and diary entries. It shows every change as a card you can undo. It knows your nutrition only with both AI consents.',
            ],
          },
          {
            p: [
              'AI answers can be wrong and are not medical advice. Enduva makes no diagnoses and recommends no treatments. More in the ',
              { text: 'AI and medical disclaimer', page: '/disclaimer/' },
              '.',
            ],
          },
        ],
      },
      {
        id: 'privacy',
        title: 'Privacy and your data',
        blocks: [
          {
            p: [
              'In the ',
              { text: 'web app’s profile', href: `${app}/profile` },
              ' you request a data export: a ZIP file with your data as JSON and the files you uploaded. The iPhone app links to the web app for this.',
            ],
          },
          'You delete your account in your profile, on the web or on your iPhone. This deletes your account and all of your data for good and signs you out on every device. If you sign in with Apple, you confirm the deletion with Apple first.',
          {
            p: [
              'Which services process your data and where, how long data is kept and what your rights are is in the ',
              { text: 'privacy policy', page: '/privacy/' },
              '. The data sources and their licences are under ',
              { text: 'Data sources', page: '/data-sources/' },
              '.',
            ],
          },
        ],
      },
      {
        id: 'faq',
        title: 'Common questions',
        blocks: [
          {
            question: 'My workouts from Apple Health don’t show up.',
            answer: [
              'First check that your consent to the processing of health data is given. iOS doesn’t tell Enduva whether you allowed reading: check Settings → Privacy & Security → Health → Enduva. Then open the app, or tap “Import now” in the Training tab.',
            ],
          },
          {
            question: 'An activity has no route.',
            answer: [
              'Apple Health sometimes syncs GPS routes later than the workout. Enduva then adds the route on its own. Indoor and pool swim workouts have no route.',
            ],
          },
          {
            question: 'Hevy doesn’t sync.',
            answer: [
              'The web app’s profile shows the status. If Hevy no longer accepts your key, connect again with a new one. Without the health data consent, nothing is transferred. After a temporary error, Enduva tries again on its own.',
            ],
          },
          {
            question: 'Does Enduva work offline?',
            answer: [
              'The iPhone app does, for the most part: diary entries, weight, strength workouts and changes to activities are saved on the device and sent once you’re online again. A meal photo is recognised then. Searching the catalog and barcodes need a connection; favourites, recent and your own foods work offline. The Watch records strength workouts without your iPhone. In the web app, a strength workout in progress stays in your browser until you finish it; everything else needs a connection.',
            ],
          },
          {
            question: 'Why is my training load empty or estimated?',
            answer: [
              'A session only gets a load once it has heart rate, pace or an RPE. For sessions without sensor data, enter a perceived exertion. Without your own thresholds, Enduva estimates them.',
            ],
          },
          {
            question: 'Why is my calorie target missing?',
            answer: [
              'Enduva needs your goal, a weight, and your date of birth and height in your profile. The diary lists what is still missing.',
            ],
          },
          {
            question: 'I have another question.',
            answer: ['Write to us with the ', { text: 'contact form', page: '/contact/' }, '.'],
          },
        ],
      },
    ],
  },
};
