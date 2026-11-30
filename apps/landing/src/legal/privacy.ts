// Privacy policy (Art. 13/14 GDPR). DRAFT for owner review (G1.1): legal texts are owner-only decisions, and the
// wording is checked in the legal review (G1.5) before G1. Based on what the system does: docs/plan (02-architecture,
// 06-deployment, 00-decisions), docs/privacy/consent-texts.md, the web session cookies (apps/web/src/auth), the data
// export (apps/api/src/data-export) and the account deletion (apps/api/src/account-deletion).
import type { LegalTexts } from './types';

const contact = { text: 'hello@binda.one', href: 'mailto:hello@binda.one' };
const ldi = { text: 'www.ldi.nrw.de', href: 'https://www.ldi.nrw.de/' };

export const privacy: LegalTexts = {
  de: {
    draft: true,
    asOf: 'Stand: Entwurf vom 30. November 2026',
    lead: 'Welche Daten Enduva verarbeitet, wozu, auf welcher Rechtsgrundlage, wie lange und welche Rechte du hast.',
    description:
      'Datenschutzerklärung von Enduva: Verantwortlicher, Zwecke und Rechtsgrundlagen, Gesundheitsdaten, KI, Empfänger, Speicherdauer und deine Rechte.',
    sections: [
      {
        id: 'controller',
        title: '1. Verantwortlicher',
        blocks: [
          'Verantwortlich für die Verarbeitung deiner personenbezogenen Daten ist:',
          {
            facts: [
              ['Anbieter', 'binda UG (haftungsbeschränkt), vertreten durch den Geschäftsführer Sören Prilop'],
              ['Anschrift', 'Niedersachsenring 23, 48147 Münster, Deutschland'],
              ['E-Mail', contact],
              [
                'Datenschutzkontakt',
                {
                  todo: 'Eigene Adresse für Datenschutzanfragen festlegen (z. B. privacy@enduva.de) und hier eintragen.',
                },
              ],
            ],
          },
          {
            todo: 'Prüfen, ob ein Datenschutzbeauftragter benannt werden muss (Art. 37 Abs. 1 lit. c DSGVO bei umfangreicher Verarbeitung von Gesundheitsdaten, § 38 BDSG). Falls ja, Kontaktdaten hier ergänzen.',
          },
        ],
      },
      {
        id: 'scope',
        title: '2. Geltungsbereich und aktueller Stand',
        blocks: [
          'Diese Erklärung gilt für die Website enduva.de, die Web-App unter app.enduva.de, die Schnittstelle api.enduva.de sowie die Enduva-Apps für iPhone und Apple Watch.',
          'Enduva ist in Entwicklung. Eine öffentliche Registrierung ist noch nicht möglich, und bis zur Freigabe für echte Daten nutzen wir ausschließlich Testkonten mit erfundenen Daten. Einige der beschriebenen Funktionen (zum Beispiel Ernährungstagebuch, Karten und KI-Funktionen) sind geplant und noch nicht verfügbar. Wir beschreiben sie hier schon, damit du vorab weißt, was mit deinen Daten geschieht.',
          {
            todo: 'Vor dem Start mit echten Nutzern (Gate G1) abgleichen, welche Funktionen tatsächlich live sind, und nicht verfügbare Funktionen kennzeichnen oder streichen.',
          },
        ],
      },
      {
        id: 'categories',
        title: '3. Welche Daten wir verarbeiten',
        blocks: [
          {
            list: [
              'Kontodaten: E-Mail-Adresse, Passwort (nur als Hash bei unserem Auth-Dienst), Anmeldemethode und bei Anmeldung mit Google oder Apple die Kennung und E-Mail-Adresse, die der Anbieter übermittelt.',
              'Profildaten: Anzeigename, Profilbild, Geburtsdatum, Geschlecht, Körpergröße, Sprache und Zeitzone.',
              'Gesundheits- und Aktivitätsdaten: Trainingseinheiten (Ausdauer und Kraft), Herzfrequenz, GPS-Strecken, Körpergewicht und weitere Körperwerte, Ernährungstagebuch sowie daraus berechnete Werte wie Trainingsbelastung. Dazu gehören Daten, die du aus Apple Health importierst oder als FIT/GPX-Datei hochlädst.',
              'Einwilligungen: welcher Einwilligung du wann, in welcher Textversion und über welche App zugestimmt hast und wann du sie widerrufen hast.',
              'Geräte- und Nutzungsdaten: Geräteart (iPhone, Apple Watch, Web), Gerätename, Sitzungskennung, Zeitpunkt der letzten Nutzung, Synchronisationsdaten sowie technische Daten wie gekürzte IP-Adressen und Fehlerberichte.',
              'Inhalte von Anfragen, die du uns per E-Mail schickst.',
            ],
          },
        ],
      },
      {
        id: 'purposes',
        title: '4. Zwecke und Rechtsgrundlagen',
        blocks: [
          { h3: '4.1 Besuch der Website enduva.de' },
          'Die Website ist eine statische Seite. Sie setzt keine Cookies, nutzt keinen lokalen Speicher, bindet keine Inhalte Dritter ein und lädt Schriften und Bilder von unserem eigenen Server. Beim Aufruf verarbeitet unser Server technisch notwendige Daten (gekürzte IP-Adresse, Zeitpunkt, aufgerufene Seite, Browserangaben), um die Seite auszuliefern und vor Missbrauch zu schützen. Rechtsgrundlage ist unser berechtigtes Interesse an einem sicheren Betrieb (Art. 6 Abs. 1 lit. f DSGVO).',
          { todo: 'Speicherdauer der Server-Logs (Dokploy/Traefik) festlegen und hier angeben.' },
          { h3: '4.2 Konto und Anmeldung' },
          'Für dein Konto verarbeiten wir deine Kontodaten, um dir den Dienst bereitzustellen (Art. 6 Abs. 1 lit. b DSGVO). Du kannst dich mit E-Mail und Passwort, per Anmeldelink, mit Google oder mit „Mit Apple anmelden“ anmelden. Bei Google und Apple erhalten wir die Daten, die der Anbieter mit deiner Zustimmung übermittelt. Bei „Mit Apple anmelden“ speichern wir zusätzlich ein verschlüsseltes Token, mit dem wir die Verknüpfung bei der Löschung deines Kontos bei Apple widerrufen. Bestätigungs-, Anmelde- und Passwort-E-Mails versenden wir über einen E-Mail-Dienstleister (siehe Abschnitt 6).',
          { h3: '4.3 Schutz vor Missbrauch bei Registrierung und Anmeldung' },
          'Auf den Seiten zur Registrierung und Anmeldung der Web-App nutzen wir Cloudflare Turnstile, um automatisierte Anmeldeversuche (Bots) abzuwehren. Dabei lädt dein Browser ein Skript von Cloudflare, und Cloudflare verarbeitet deine IP-Adresse und technische Merkmale deines Browsers. Rechtsgrundlage ist unser berechtigtes Interesse an der Sicherheit des Dienstes (Art. 6 Abs. 1 lit. f DSGVO).',
          {
            todo: 'Prüfen, ob Turnstile Daten auf dem Endgerät speichert oder ausliest (§ 25 TDDDG), und die Übermittlung an Cloudflare in die USA (Datenschutzrahmen EU–USA) bestätigen.',
          },
          { h3: '4.4 Profil' },
          'Deine Profildaten nutzen wir, um den Dienst anzupassen, zum Beispiel für Herzfrequenzzonen und Kalorienziele (Art. 6 Abs. 1 lit. b DSGVO). Soweit Profilwerte Rückschlüsse auf deine Gesundheit zulassen, verarbeiten wir sie wie Gesundheitsdaten nur mit deiner Einwilligung (Abschnitt 4.5).',
          {
            todo: 'In der Rechtsprüfung (G1.5) festlegen, welche Profilfelder (z. B. Geburtsdatum, Geschlecht, Größe, Gewicht) als Gesundheitsdaten gelten.',
          },
          { h3: '4.5 Gesundheits- und Aktivitätsdaten' },
          'Gesundheitsdaten verarbeiten wir nur mit deiner ausdrücklichen Einwilligung (Art. 9 Abs. 2 lit. a DSGVO in Verbindung mit Art. 6 Abs. 1 lit. a DSGVO). Wir fragen sie im Onboarding und in den Einstellungen getrennt von allen anderen Entscheidungen ab. Ohne diese Einwilligung kannst du dein Konto nutzen, aber keine Gesundheitsdaten erfassen oder importieren.',
          'Den Import aus Apple Health erlaubst du zusätzlich im Systemdialog von iOS. Daten aus Apple Health nutzen wir nur für die Funktionen von Enduva, nie für Werbung, und geben sie nicht für andere Zwecke weiter.',
          'Du kannst die Einwilligung jederzeit in den Einstellungen widerrufen. Ab dem Widerruf erfassen, importieren und verarbeiten wir keine Gesundheitsdaten mehr, und KI-Funktionen sind gesperrt. Datenexport und Kontolöschung bleiben verfügbar. Deine gespeicherten Gesundheitsdaten löschen wir nach einer Frist von 30 Tagen, damit du sie vorher exportieren kannst, es sei denn, du willigst in dieser Zeit erneut ein. Die Rechtmäßigkeit der Verarbeitung bis zum Widerruf bleibt unberührt.',
          { h3: '4.6 KI-Funktionen' },
          'KI-Funktionen sind optional. Für jede Funktion fragen wir eine eigene Einwilligung ab: KI für Ernährung (zum Beispiel Erfassung per Foto oder Freitext) und KI für Training (Trainingspläne, Analysen und Chat-Coach). Rechtsgrundlage ist deine ausdrückliche Einwilligung (Art. 9 Abs. 2 lit. a und Art. 6 Abs. 1 lit. a DSGVO). Daten gehen nur an einen KI-Anbieter, wenn sowohl die KI-Einwilligung für diese Funktion als auch die Einwilligung für Gesundheitsdaten aktiv ist. Wir senden nur die Daten, die die jeweilige Funktion braucht, und prüfen deine Einwilligung unmittelbar vor jedem Aufruf erneut.',
          'Derzeit nutzt Enduva keinen KI-Anbieter, und die KI-Funktionen sind noch nicht verfügbar.',
          {
            todo: 'Vor dem Start der KI-Funktionen (Aufgabe 1.8): Anbieter (geplant: OpenAI), Auftragsverarbeitungsvertrag, Speicherdauer beim Anbieter, Verarbeitungsregion, Übermittlungsgrundlage (Datenschutzrahmen EU–USA oder Standardvertragsklauseln) und den Verzicht auf Training mit deinen Daten hier ergänzen. Ebenso die Löschfrist für Mahlzeitenfotos nach der Erkennung.',
          },
          { h3: '4.7 Einwilligungen und Datenschutzprotokoll' },
          'Jede Einwilligung speichern wir mit Zweck, Textversion, Zeitpunkt und App, ebenso einen Widerruf. So können wir nachweisen, dass du eingewilligt hast (Art. 6 Abs. 1 lit. c in Verbindung mit Art. 7 Abs. 1 DSGVO). Kontolöschungen, Änderungen deiner Einwilligungen und abgeschlossene Löschungen von Gesundheitsdaten halten wir zusätzlich in einem Datenschutzprotokoll außerhalb unserer Hauptdatenbank fest. Es stellt sicher, dass eine Wiederherstellung aus einer Sicherung keine widerrufene Einwilligung reaktiviert und keine gelöschten Daten zurückbringt (Art. 6 Abs. 1 lit. c und f DSGVO).',
          {
            todo: 'Speicherdauer der Einwilligungsnachweise und des Datenschutzprotokolls festlegen (der Plan nennt keine).',
          },
          { h3: '4.8 Geräte und Synchronisation' },
          'Damit iPhone, Apple Watch und Web-App denselben Stand haben, speichern wir die angemeldeten Geräte und die Änderungen, die sie übertragen. In der Geräteliste kannst du einzelne Geräte abmelden. Rechtsgrundlage ist Art. 6 Abs. 1 lit. b DSGVO.',
          { h3: '4.9 Fehlerberichte und Protokolle' },
          'Um Fehler zu finden und den Dienst sicher zu betreiben, erfassen wir Fehlerberichte mit GlitchTip, das wir selbst auf unserem Server betreiben (Art. 6 Abs. 1 lit. f DSGVO). Bevor ein Bericht gesendet wird, entfernen wir personenbezogene Inhalte wie E-Mail-Adressen, Tokens und Gesundheitsdaten. IP-Adressen werden auf die ersten drei Blöcke gekürzt. Fehler aus deinem Browser laufen über unseren eigenen Server, nicht direkt an Dritte. Unsere Server-Protokolle enthalten keine Gesundheitsdaten und keine Tokens, und IP-Adressen werden auch dort gekürzt.',
          { h3: '4.10 Karten' },
          'Aktivitätskarten in der Web-App (geplant) laden wir über einen eigenen Kachel-Server von OpenFreeMap. Dein Browser kontaktiert OpenFreeMap nicht, und wir speichern nicht, wer welchen Kartenausschnitt ansieht. In der iPhone-App zeigt Apple Karten (MapKit) an; dafür gelten die Datenschutzbestimmungen von Apple.',
          { h3: '4.11 Kontakt per E-Mail' },
          'Wenn du uns schreibst, verarbeiten wir deine Angaben, um deine Anfrage zu beantworten (Art. 6 Abs. 1 lit. b DSGVO bei Fragen zu deinem Konto, sonst Art. 6 Abs. 1 lit. f DSGVO).',
        ],
      },
      {
        id: 'cookies',
        title: '5. Cookies und Speicherung auf deinem Gerät',
        blocks: [
          'Die Website enduva.de setzt keine Cookies. Die Web-App setzt nur Cookies, die für den Dienst technisch erforderlich sind (§ 25 Abs. 2 Nr. 2 TDDDG). Wir nutzen keine Analyse-, Tracking- oder Werbe-Cookies.',
          {
            facts: [
              [
                'enduva-session-a, enduva-session-b, enduva-login, enduva-ended-a, enduva-ended-b',
                'Hält dich angemeldet (bis zu 30 Tage). Nur für unseren Server lesbar (HttpOnly).',
              ],
              [
                'enduva-oauth und der Status von „Mit Apple anmelden“',
                'Sichert die Anmeldung mit Google oder Apple ab (10 Minuten).',
              ],
              ['enduva-locale', 'Merkt sich die gewählte Sprache.'],
            ],
          },
          'Die iPhone- und Apple-Watch-Apps speichern deine Anmeldung im Schlüsselbund des Geräts und deine Daten in einer lokalen Datenbank, damit sie auch offline funktionieren. Beim Abmelden werden sie vom Gerät entfernt.',
          { todo: 'Speicherdauer des Sprach-Cookies (enduva-locale) festlegen und angeben.' },
        ],
      },
      {
        id: 'recipients',
        title: '6. Empfänger und Auftragsverarbeiter',
        blocks: [
          'Wir verkaufen deine Daten nicht und geben sie nicht für Werbung weiter. Für den Betrieb nutzen wir die folgenden Dienstleister. Soweit sie in unserem Auftrag tätig sind, haben wir mit ihnen einen Vertrag zur Auftragsverarbeitung nach Art. 28 DSGVO geschlossen.',
          {
            facts: [
              [
                'Supabase (Datenbank, Anmeldung, Dateispeicher)',
                'Supabase, Inc., USA; deine Daten liegen in einem Rechenzentrum in der EU.',
              ],
              [
                'Server für Web-App, Schnittstelle, Fehlerberichte und Kachel-Server',
                { todo: 'Hosting-Anbieter und Standort des Dokploy-Servers eintragen.' },
              ],
              ['Resend (E-Mail-Versand)', 'Resend (Plus Five Five, Inc.), USA; Versand über die Region Irland (EU).'],
              ['Cloudflare Turnstile (Schutz vor Bots)', 'Cloudflare, Inc., USA.'],
              ['Google (nur bei Anmeldung mit Google)', 'Google Ireland Limited, Irland.'],
              [
                'Apple (nur bei „Mit Apple anmelden“, Apple Health und Apple-Karten)',
                'Apple Distribution International Ltd., Irland.',
              ],
              [
                'Sicherungen der Datenbank und Dateien',
                {
                  todo: 'Anbieter und Standort des verschlüsselten Sicherungsspeichers eintragen (S3-kompatibel, geplant).',
                },
              ],
              ['KI-Anbieter', { todo: 'Noch nicht im Einsatz; vor Aufgabe 1.8 eintragen (geplant: OpenAI).' }],
            ],
          },
          {
            todo: 'Für jeden Anbieter bestätigen, dass ein Auftragsverarbeitungsvertrag besteht, und die Rolle von Google und Apple bei der Anmeldung (eigene Verantwortliche) prüfen.',
          },
        ],
      },
      {
        id: 'transfers',
        title: '7. Übermittlung in Drittländer',
        blocks: [
          'Einige Dienstleister haben ihren Sitz in den USA. Wo Daten dorthin übermittelt werden oder ein Zugriff von dort möglich ist, stützen wir uns auf einen Angemessenheitsbeschluss der EU-Kommission (Datenschutzrahmen EU–USA) oder auf Standardvertragsklauseln (Art. 45 und 46 DSGVO).',
          {
            todo: 'Für Supabase, Resend und Cloudflare (und später den KI-Anbieter) prüfen und eintragen: Zertifizierung nach dem Datenschutzrahmen EU–USA oder Standardvertragsklauseln, und ob Zugriffe aus den USA möglich sind.',
          },
        ],
      },
      {
        id: 'retention',
        title: '8. Speicherdauer und Löschung',
        blocks: [
          'Wir speichern deine Daten, solange du dein Konto hast und sie für den jeweiligen Zweck nötig sind. Im Einzelnen:',
          {
            facts: [
              [
                'Kontolöschung',
                'Du kannst dein Konto jederzeit in den Einstellungen löschen. Ab diesem Zeitpunkt ist es gesperrt. Wir löschen dann deine Daten, deine Dateien und offene Aufträge und widerrufen eine Verknüpfung mit „Mit Apple anmelden“.',
              ],
              [
                'Gesundheitsdaten nach Widerruf',
                '30 Tage, damit du sie exportieren kannst; danach werden sie gelöscht.',
              ],
              ['Datenexport', 'Die Exportdatei steht 24 Stunden zum Herunterladen bereit und wird dann gelöscht.'],
              [
                'Gelöschte Einträge (Synchronisation)',
                'Löschvermerke bleiben 90 Tage gespeichert, damit alle Geräte die Löschung übernehmen.',
              ],
              ['Fehlerberichte', '30 Tage.'],
              [
                'Sicherungen',
                'Datenbank- und Dateisicherungen bis zu 30 Tage. Nach einer Wiederherstellung übernehmen wir alle Löschungen und Widerrufe aus dem Datenschutzprotokoll erneut, bevor der Dienst wieder startet.',
              ],
              ['Einwilligungsnachweise und Datenschutzprotokoll', { todo: 'Frist festlegen.' }],
              ['Server-Protokolle', { todo: 'Frist festlegen.' }],
            ],
          },
          'Gesetzliche Aufbewahrungspflichten, etwa aus dem Handels- und Steuerrecht, bleiben unberührt. Solche Daten sperren wir für jede andere Nutzung.',
        ],
      },
      {
        id: 'rights',
        title: '9. Deine Rechte',
        blocks: [
          'Du hast jederzeit das Recht auf:',
          {
            list: [
              'Auskunft über deine Daten (Art. 15 DSGVO),',
              'Berichtigung unrichtiger Daten (Art. 16 DSGVO),',
              'Löschung (Art. 17 DSGVO), direkt über „Konto löschen“ in den Einstellungen,',
              'Einschränkung der Verarbeitung (Art. 18 DSGVO),',
              'Datenübertragbarkeit (Art. 20 DSGVO), direkt über den Datenexport in den Einstellungen (ZIP-Datei mit deinen Daten im JSON-Format und deinen Dateien),',
              'Widerspruch gegen Verarbeitungen auf Grundlage berechtigter Interessen (Art. 21 DSGVO),',
              'Widerruf erteilter Einwilligungen mit Wirkung für die Zukunft (Art. 7 Abs. 3 DSGVO), jederzeit in den Einstellungen.',
            ],
          },
          'Für alle anderen Anliegen genügt eine E-Mail an uns (Abschnitt 1).',
          'Du hast außerdem das Recht, dich bei einer Datenschutz-Aufsichtsbehörde zu beschweren (Art. 77 DSGVO). Für uns zuständig ist:',
          {
            facts: [
              ['Behörde', 'Landesbeauftragte für Datenschutz und Informationsfreiheit Nordrhein-Westfalen (LDI NRW)'],
              ['Anschrift', 'Kavalleriestraße 2–4, 40213 Düsseldorf'],
              ['Website', ldi],
            ],
          },
        ],
      },
      {
        id: 'automated',
        title: '10. Keine automatisierten Entscheidungen',
        blocks: [
          'Wir treffen keine automatisierten Entscheidungen, die dir gegenüber rechtliche Wirkung entfalten oder dich in ähnlicher Weise erheblich beeinträchtigen (Art. 22 DSGVO). Trainingspläne, Kalorienziele und KI-Antworten sind Vorschläge, über die du selbst entscheidest. Wir erstellen keine Profile für Werbezwecke.',
        ],
      },
      {
        id: 'required',
        title: '11. Pflicht zur Bereitstellung',
        blocks: [
          'Für ein Konto brauchen wir deine E-Mail-Adresse oder eine Anmeldung über Google oder Apple. Alle Einwilligungen sind freiwillig. Ohne die Einwilligung für Gesundheitsdaten oder für KI kannst du die betreffenden Funktionen nicht nutzen, den Rest des Dienstes aber schon.',
        ],
      },
      {
        id: 'security',
        title: '12. Sicherheit',
        blocks: [
          'Wir übertragen Daten nur verschlüsselt (TLS), speichern Dateien in privaten Speicherbereichen, die nur unsere Schnittstelle nach einer Berechtigungsprüfung ausliefert, verschlüsseln Sicherungen und trennen die Daten verschiedener Nutzer in der Datenbank auch technisch.',
        ],
      },
      {
        id: 'age',
        title: '13. Mindestalter',
        blocks: [
          {
            todo: 'Mindestalter festlegen (z. B. 16 Jahre, vgl. Art. 8 DSGVO) und mit den Nutzungsbedingungen abstimmen.',
          },
        ],
      },
      {
        id: 'changes',
        title: '14. Änderungen',
        blocks: [
          'Wir passen diese Erklärung an, wenn sich der Dienst oder die Rechtslage ändert. Ändert sich der Inhalt einer Einwilligung wesentlich, fragen wir dich erneut.',
          {
            todo: 'Die erneute Abfrage nach einer wesentlichen Änderung einer Einwilligung ist noch nicht umgesetzt (Folgeaufgabe aus 0.13a); vor G1 umsetzen oder den Satz anpassen.',
          },
        ],
      },
    ],
  },
  en: {
    draft: true,
    asOf: 'As of: draft of 30 November 2026. The German version is authoritative.',
    lead: 'What data Enduva processes, why, on which legal basis, for how long, and what your rights are.',
    description:
      'Privacy policy of Enduva: controller, purposes and legal bases, health data, AI, recipients, retention and your rights.',
    sections: [
      {
        id: 'controller',
        title: '1. Controller',
        blocks: [
          'The controller responsible for processing your personal data is:',
          {
            facts: [
              ['Provider', 'binda UG (haftungsbeschränkt), represented by its managing director Sören Prilop'],
              ['Address', 'Niedersachsenring 23, 48147 Münster, Germany'],
              ['Email', contact],
              [
                'Privacy contact',
                { todo: 'Decide on an address for privacy requests (e.g. privacy@enduva.de) and add it here.' },
              ],
            ],
          },
          {
            todo: 'Check whether a data protection officer must be appointed (Art. 37(1)(c) GDPR for large-scale processing of health data, § 38 BDSG). If so, add the contact details here.',
          },
        ],
      },
      {
        id: 'scope',
        title: '2. Scope and current status',
        blocks: [
          'This policy covers the enduva.de website, the web app at app.enduva.de, the API at api.enduva.de and the Enduva apps for iPhone and Apple Watch.',
          'Enduva is in development. Public sign-up is not open yet, and until we are cleared for real data we only use test accounts with made-up data. Some of the features described here (for example the food diary, maps and the AI features) are planned and not available yet. We describe them already so that you know in advance what happens to your data.',
          {
            todo: 'Before opening to real users (gate G1), check which features are actually live and mark or remove the ones that are not.',
          },
        ],
      },
      {
        id: 'categories',
        title: '3. What data we process',
        blocks: [
          {
            list: [
              'Account data: email address, password (only as a hash at our auth service), sign-in method and, for Google or Apple sign-in, the identifier and email address the provider passes on.',
              'Profile data: display name, profile picture, date of birth, sex, height, language and time zone.',
              'Health and activity data: workouts (endurance and strength), heart rate, GPS routes, body weight and other body measurements, food diary and values derived from them such as training load. This includes data you import from Apple Health or upload as a FIT/GPX file.',
              'Consents: which consent you gave when, in which text version and through which app, and when you withdrew it.',
              'Device and usage data: device kind (iPhone, Apple Watch, web), device name, session identifier, time of last use, sync data and technical data such as truncated IP addresses and error reports.',
              'The content of requests you send us by email.',
            ],
          },
        ],
      },
      {
        id: 'purposes',
        title: '4. Purposes and legal bases',
        blocks: [
          { h3: '4.1 Visiting the enduva.de website' },
          'The website is a static site. It sets no cookies, uses no local storage, embeds no third-party content and loads fonts and images from our own server. When you open it, our server processes technically necessary data (truncated IP address, time, page requested, browser information) to deliver the page and protect it from abuse. The legal basis is our legitimate interest in secure operation (Art. 6(1)(f) GDPR).',
          { todo: 'Decide on the retention period of the server logs (Dokploy/Traefik) and state it here.' },
          { h3: '4.2 Account and sign-in' },
          'We process your account data to provide the service to you (Art. 6(1)(b) GDPR). You can sign in with email and password, with a sign-in link, with Google or with Sign in with Apple. For Google and Apple, we receive the data the provider passes on with your agreement. For Sign in with Apple, we also store an encrypted token that we use to revoke the link with Apple when you delete your account. We send confirmation, sign-in and password emails through an email service provider (see section 6).',
          { h3: '4.3 Protection against abuse at sign-up and sign-in' },
          "On the web app's sign-up and sign-in pages we use Cloudflare Turnstile to fend off automated sign-in attempts (bots). Your browser loads a script from Cloudflare, and Cloudflare processes your IP address and technical characteristics of your browser. The legal basis is our legitimate interest in the security of the service (Art. 6(1)(f) GDPR).",
          {
            todo: 'Check whether Turnstile stores or reads data on the device (§ 25 TDDDG), and confirm the transfer to Cloudflare in the USA (EU–US Data Privacy Framework).',
          },
          { h3: '4.4 Profile' },
          'We use your profile data to tailor the service, for example for heart rate zones and calorie targets (Art. 6(1)(b) GDPR). Where profile values allow conclusions about your health, we process them like health data, only with your consent (section 4.5).',
          {
            todo: 'In the legal review (G1.5), decide which profile fields (e.g. date of birth, sex, height, weight) count as health data.',
          },
          { h3: '4.5 Health and activity data' },
          'We process health data only with your explicit consent (Art. 9(2)(a) GDPR together with Art. 6(1)(a) GDPR). We ask for it in onboarding and in the settings, separately from every other decision. Without this consent you can use your account, but you cannot record or import health data.',
          "You also allow the import from Apple Health in the iOS system dialog. We use data from Apple Health only for Enduva's features, never for advertising, and do not pass it on for other purposes.",
          'You can withdraw your consent at any time in the settings. From then on we no longer record, import or process health data, and the AI features are blocked. Data export and account deletion stay available. We delete your stored health data after a period of 30 days, so that you can export it first, unless you consent again within that time. Withdrawal does not affect the lawfulness of processing before it.',
          { h3: '4.6 AI features' },
          'The AI features are optional. We ask for a separate consent for each feature: AI for nutrition (for example logging by photo or free text) and AI for training (training plans, analyses and the chat coach). The legal basis is your explicit consent (Art. 9(2)(a) and Art. 6(1)(a) GDPR). Data goes to an AI provider only while both the AI consent for that feature and the health-data consent are active. We send only the data the feature needs and check your consent again right before every call.',
          'Enduva currently uses no AI provider, and the AI features are not available yet.',
          {
            todo: "Before the AI features launch (task 1.8): add the provider (planned: OpenAI), the data processing agreement, the provider's retention, the processing region, the transfer basis (EU–US Data Privacy Framework or standard contractual clauses) and that your data is not used for training. Also the deletion period for meal photos after recognition.",
          },
          { h3: '4.7 Consents and privacy event log' },
          'We store every consent with its purpose, text version, time and app, and likewise every withdrawal. This lets us prove that you consented (Art. 6(1)(c) together with Art. 7(1) GDPR). We also record account deletions, changes to your consents and completed deletions of health data in a privacy event log outside our main database. It ensures that restoring a backup cannot reactivate a withdrawn consent or bring back deleted data (Art. 6(1)(c) and (f) GDPR).',
          {
            todo: 'Decide on the retention period of the consent records and the privacy event log (the plan has none).',
          },
          { h3: '4.8 Devices and sync' },
          'So that your iPhone, Apple Watch and the web app share the same state, we store your signed-in devices and the changes they send. You can sign out single devices in the device list. The legal basis is Art. 6(1)(b) GDPR.',
          { h3: '4.9 Error reports and logs' },
          'To find errors and run the service securely, we collect error reports with GlitchTip, which we run ourselves on our server (Art. 6(1)(f) GDPR). Before a report is sent, we remove personal content such as email addresses, tokens and health data. IP addresses are truncated to their first three blocks. Errors from your browser go through our own server, not directly to third parties. Our server logs contain no health data and no tokens, and IP addresses are truncated there as well.',
          { h3: '4.10 Maps' },
          "Activity maps in the web app (planned) load tiles from OpenFreeMap through our own tile server. Your browser does not contact OpenFreeMap, and we do not store who views which map area. In the iPhone app, Apple shows the maps (MapKit); Apple's privacy terms apply to that.",
          { h3: '4.11 Contact by email' },
          'When you write to us, we process your details to answer your request (Art. 6(1)(b) GDPR for questions about your account, otherwise Art. 6(1)(f) GDPR).',
        ],
      },
      {
        id: 'cookies',
        title: '5. Cookies and storage on your device',
        blocks: [
          'The enduva.de website sets no cookies. The web app sets only cookies that are technically necessary for the service (§ 25(2) no. 2 TDDDG). We use no analytics, tracking or advertising cookies.',
          {
            facts: [
              [
                'enduva-session-a, enduva-session-b, enduva-login, enduva-ended-a, enduva-ended-b',
                'Keep you signed in (up to 30 days). Readable only by our server (HttpOnly).',
              ],
              [
                'enduva-oauth and the Sign in with Apple state',
                'Secure the sign-in with Google or Apple (10 minutes).',
              ],
              ['enduva-locale', 'Remembers the language you chose.'],
            ],
          },
          'The iPhone and Apple Watch apps store your sign-in in the device keychain and your data in a local database, so that they also work offline. Signing out removes them from the device.',
          { todo: 'Decide on the lifetime of the language cookie (enduva-locale) and state it.' },
        ],
      },
      {
        id: 'recipients',
        title: '6. Recipients and processors',
        blocks: [
          'We do not sell your data or pass it on for advertising. We use the following service providers to run Enduva. Where they act on our behalf, we have concluded a data processing agreement with them under Art. 28 GDPR.',
          {
            facts: [
              [
                'Supabase (database, sign-in, file storage)',
                'Supabase, Inc., USA; your data is stored in a data centre in the EU.',
              ],
              [
                'Server for the web app, API, error reports and tile server',
                { todo: 'Add the hosting provider and location of the Dokploy server.' },
              ],
              [
                'Resend (email delivery)',
                'Resend (Plus Five Five, Inc.), USA; sending through the Ireland region (EU).',
              ],
              ['Cloudflare Turnstile (bot protection)', 'Cloudflare, Inc., USA.'],
              ['Google (only for sign-in with Google)', 'Google Ireland Limited, Ireland.'],
              [
                'Apple (only for Sign in with Apple, Apple Health and Apple Maps)',
                'Apple Distribution International Ltd., Ireland.',
              ],
              [
                'Backups of the database and files',
                { todo: 'Add the provider and location of the encrypted backup storage (S3-compatible, planned).' },
              ],
              ['AI provider', { todo: 'Not in use yet; add before task 1.8 (planned: OpenAI).' }],
            ],
          },
          {
            todo: 'Confirm a data processing agreement with every provider, and check the role of Google and Apple at sign-in (separate controllers).',
          },
        ],
      },
      {
        id: 'transfers',
        title: '7. Transfers to third countries',
        blocks: [
          'Some service providers are based in the USA. Where data is transferred there or can be accessed from there, we rely on an adequacy decision of the European Commission (EU–US Data Privacy Framework) or on standard contractual clauses (Art. 45 and 46 GDPR).',
          {
            todo: 'For Supabase, Resend and Cloudflare (and later the AI provider), check and add: certification under the EU–US Data Privacy Framework or standard contractual clauses, and whether access from the USA is possible.',
          },
        ],
      },
      {
        id: 'retention',
        title: '8. Retention and deletion',
        blocks: [
          'We keep your data as long as you have your account and the data is needed for its purpose. In detail:',
          {
            facts: [
              [
                'Account deletion',
                'You can delete your account at any time in the settings. From that moment it is locked. We then delete your data, your files and pending jobs, and revoke a Sign in with Apple link.',
              ],
              ['Health data after withdrawal', '30 days, so that you can export it; then it is deleted.'],
              ['Data export', 'The export file is available for download for 24 hours and is deleted after that.'],
              [
                'Deleted entries (sync)',
                'Deletion markers are kept for 90 days so that every device picks up the deletion.',
              ],
              ['Error reports', '30 days.'],
              [
                'Backups',
                'Database and file backups for up to 30 days. After a restore, we re-apply every deletion and withdrawal from the privacy event log before the service starts again.',
              ],
              ['Consent records and privacy event log', { todo: 'Decide on the period.' }],
              ['Server logs', { todo: 'Decide on the period.' }],
            ],
          },
          'Statutory retention obligations, for example under commercial and tax law, remain unaffected. We block such data for any other use.',
        ],
      },
      {
        id: 'rights',
        title: '9. Your rights',
        blocks: [
          'You have the right at any time to:',
          {
            list: [
              'access your data (Art. 15 GDPR),',
              'have incorrect data corrected (Art. 16 GDPR),',
              'erasure (Art. 17 GDPR), directly through "Delete account" in the settings,',
              'restriction of processing (Art. 18 GDPR),',
              'data portability (Art. 20 GDPR), directly through the data export in the settings (a ZIP file with your data as JSON and your files),',
              'object to processing based on legitimate interests (Art. 21 GDPR),',
              'withdraw consents with effect for the future (Art. 7(3) GDPR), at any time in the settings.',
            ],
          },
          'For anything else, an email to us is enough (section 1).',
          'You also have the right to lodge a complaint with a data protection supervisory authority (Art. 77 GDPR). The authority responsible for us is:',
          {
            facts: [
              ['Authority', 'Landesbeauftragte für Datenschutz und Informationsfreiheit Nordrhein-Westfalen (LDI NRW)'],
              ['Address', 'Kavalleriestraße 2–4, 40213 Düsseldorf, Germany'],
              ['Website', ldi],
            ],
          },
        ],
      },
      {
        id: 'automated',
        title: '10. No automated decisions',
        blocks: [
          'We make no automated decisions that produce legal effects concerning you or similarly significantly affect you (Art. 22 GDPR). Training plans, calorie targets and AI answers are suggestions that you decide on yourself. We do not build profiles for advertising.',
        ],
      },
      {
        id: 'required',
        title: '11. Obligation to provide data',
        blocks: [
          'For an account we need your email address or a sign-in through Google or Apple. All consents are voluntary. Without the consent for health data or for AI you cannot use the features concerned, but you can use the rest of the service.',
        ],
      },
      {
        id: 'security',
        title: '12. Security',
        blocks: [
          "We transfer data only encrypted (TLS), keep files in private storage that only our API serves after an authorisation check, encrypt backups and also separate different users' data technically in the database.",
        ],
      },
      {
        id: 'age',
        title: '13. Minimum age',
        blocks: [{ todo: 'Decide on a minimum age (e.g. 16, cf. Art. 8 GDPR) and align it with the terms of use.' }],
      },
      {
        id: 'changes',
        title: '14. Changes',
        blocks: [
          'We update this policy when the service or the law changes. If the content of a consent changes materially, we ask you again.',
          {
            todo: 'Asking again after a material change of a consent is not built yet (follow-up from 0.13a); build it before G1 or change this sentence.',
          },
        ],
      },
    ],
  },
};
