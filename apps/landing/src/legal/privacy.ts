// Privacy policy (Art. 13/14 GDPR). Approved by the owner on #279 (G1.1); legal texts are owner-only decisions, and the
// wording is checked in the legal review (G1.5) before G1. It describes only what the system does today; planned
// behaviour is an owner TODO until its task ships. Sources: the web session cookies (apps/web/src/auth,
// apps/web/paraglide.options.mjs), Turnstile on web and iOS sign-in, the profile and consent endpoints
// (apps/api/src/me, apps/api/src/consent), the data export (apps/api/src/data-export), the account deletion
// (apps/api/src/account-deletion), the API logger (apps/api/src/logging), the error scrubber
// (packages/error-tracking), deploy/landing.nginx.conf and docs/runbooks (GlitchTip, Supabase bootstrap).
import type { LegalTexts } from './types';

const contact = { text: 'hello@binda.one', href: 'mailto:hello@binda.one' };
const ldi = { text: 'www.ldi.nrw.de', href: 'https://www.ldi.nrw.de/' };

export const privacy: LegalTexts = {
  de: {
    asOf: 'Stand: 8. Dezember 2026',
    lead: 'Welche Daten Enduva verarbeitet, wozu, auf welcher Rechtsgrundlage, wie lange und welche Rechte du hast.',
    description:
      'Datenschutzerklärung von Enduva: Verantwortlicher, Zwecke und Rechtsgrundlagen, Gesundheitsdaten, Einwilligungen, Empfänger, Speicherdauer und deine Rechte.',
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
            ],
          },
          'Für Fragen zum Datenschutz erreichst du uns unter derselben Adresse. Einen Datenschutzbeauftragten haben wir nicht benannt.',
        ],
      },
      {
        id: 'scope',
        title: '2. Geltungsbereich und aktueller Stand',
        blocks: [
          'Diese Erklärung gilt für die Website enduva.de, die Web-App unter app.enduva.de, die Schnittstelle api.enduva.de sowie die Enduva-Apps für iPhone und Apple Watch.',
          'Enduva ist in Entwicklung. Eine öffentliche Registrierung ist noch nicht möglich, und bis zur Freigabe für echte Daten nutzen wir ausschließlich Testkonten mit erfundenen Daten. Diese Erklärung beschreibt, was Enduva heute tut. Die Apple-Watch-App verarbeitet derzeit noch keine Nutzerdaten.',
          {
            todo: 'Geplante Funktionen beschreiben, sobald sie verfügbar sind: Trainings und Import aus Apple Health (1.3a), FIT/GPX-Import, Synchronisation mit Geräteliste und Offline-Speicher, Ernährungstagebuch (1.7), KI-Funktionen (1.8), Karten, öffentliche Freigabe-Links (1.10), Profilbild.',
          },
        ],
      },
      {
        id: 'categories',
        title: '3. Welche Daten wir verarbeiten',
        blocks: [
          {
            list: [
              'Kontodaten: E-Mail-Adresse, Passwort (nur als Hash bei unserem Anmeldedienst), Anmeldemethode, dein Tarif und bei Anmeldung mit Google oder Apple die Kennung und E-Mail-Adresse, die der Anbieter übermittelt.',
              'Profildaten und Einstellungen: Anzeigename, Geburtsdatum, Geschlecht, Körpergröße, Trainingsziele (z. B. Ausdauer, Kraft, Abnehmen), Sprache, Zeitzone, ob du das Onboarding abgeschlossen hast, und deine App-Einstellungen (z. B. Darstellung und Wochenbeginn).',
              'Gesundheitsdaten, die wir nur mit deiner Einwilligung annehmen (Abschnitt 4.5): die Körpergröße aus deinem Profil; Körperdaten wie Gewicht, Körperfettanteil und Körperumfänge (z. B. Taille, Hüfte), die du einträgst oder aus Apple Health übernimmst; deine Trainings (siehe „Trainingsdaten“); dein Ernährungstagebuch mit Lebensmitteln, Mengen, Nährwerten, Mahlzeit und Tag sowie deine Wassereinträge; dein Ernährungsziel (z. B. Abnehmen, Tempo, Aktivitätsniveau, Eiweiß- und Fettanteil). Deine täglichen Zielwerte für Energie und Nährstoffe berechnen wir bei jeder Anfrage aus diesen Daten und speichern sie nicht.',
              'Medikamentenzeiträume, z. B. für GLP-1-Medikamente: Wirkstoff, Dosis, Einnahmerhythmus (täglich oder wöchentlich), Zeitraum und die Wirkung auf dein tägliches Energieziel, die du selbst festlegst (keine, ein fester kcal-Wert oder ein Prozentsatz). Wir nutzen sie nur, um dein Energieziel anzupassen, und geben keine medizinische Empfehlung. Sie sind Gesundheitsdaten (Art. 9 DSGVO): Anlegen und ändern kannst du sie nur mit deiner Einwilligung für Gesundheitsdaten (Abschnitt 4.5), ansehen und löschen auch ohne sie.',
              'Trainingsdaten: Ausdaueraktivitäten mit Sportart, Zeit, Dauer, Strecke, Höhenmetern, Herzfrequenz, Geschwindigkeit, Trittfrequenz, Leistung, Energieverbrauch, Belastungsempfinden, Titel und Notizen, bei Aufzeichnungen mit GPS auch die Route; Krafttrainings mit Übungen, Sätzen, Gewichten und Wiederholungen; VO2max-Messwerte. Sie stammen aus Apple Health, aus FIT-, GPX- oder TCX-Dateien, die du hochlädst (die Originaldatei speichern wir mit), aus Hevy oder aus deiner eigenen Eingabe. Krafttrainings, die du mit der iPhone- oder Apple-Watch-App aufzeichnest, speichert die App mit deiner Erlaubnis für Apple Health auch dort. Daraus berechnen wir Trainingsbelastung, Fitness- und Ermüdungsverlauf, VO2max-Schätzungen, Herzfrequenz- und Tempo-Schwellen und Bestleistungen.',
              'Trainingsroutinen und eigene Übungen, eigene Lebensmittel und Favoriten, die du anlegst.',
              'Fotos für die KI-Funktionen: Mahlzeitenfotos und Fotos von Nährwerttabellen. Wir speichern sie nur kurz in einem privaten Speicherbereich. Zur Auswertung laden wir ein Foto von dort, entfernen seine Metadaten (z. B. Aufnahmeort und -zeit) und senden es erst danach an die KI. Direkt nach der Auswertung löschen wir es. Ein Foto, das nicht ausgewertet wird, löscht eine stündliche Bereinigung, sobald es älter als 3 Stunden ist, also spätestens nach 4 Stunden.',
              'KI-Ergebnisse: Auswertungen deiner Aktivitäten, bei der Mahlzeitenerkennung deine Beschreibung, die erkannten Lebensmittel, Rückfragen und deine Antworten, sowie je KI-Aufruf ein Nutzungseintrag (Funktion, Modell, Anzahl der Tokens, ohne Inhalte).',
              'Hevy-Verbindung: dein Hevy-API-Schlüssel (nur verschlüsselt gespeichert), der Stand der Synchronisierung und welche Hevy-Trainings und -Übungsvorlagen zu welchen Einträgen in Enduva geworden sind.',
              'Freigaben und Privatsphäre-Zonen: öffentliche Links, mit denen du einzelne Aktivitäten teilst (wahlweise mit Route und Herzfrequenz), und Zonen (Mittelpunkt und Radius, z. B. um dein Zuhause), die wir auf geteilten Routen ausblenden.',
              'Einwilligungen: welcher Einwilligung du wann, in welcher Textversion und über welche App zugestimmt hast und wann du sie widerrufen hast.',
              'Technische Daten: Anmeldesitzungen, deine Geräte (Art, Name, zuletzt aktiv), Synchronisationsvorgänge, Fehlerberichte und Server-Protokolle (Abschnitt 4.8).',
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
          'Die Website ist eine statische Seite. Sie setzt keine Cookies, nutzt keinen lokalen Speicher, bindet keine Inhalte Dritter ein und lädt Schriften und Bilder von unserem eigenen Server. Der Webserver der Website führt kein Zugriffsprotokoll. Damit die Seite ausgeliefert werden kann, verarbeitet unser Server technisch notwendige Daten wie deine IP-Adresse. Server-Protokolle werden nach 7 Tagen gelöscht. Rechtsgrundlage ist unser berechtigtes Interesse an einem sicheren Betrieb (Art. 6 Abs. 1 lit. f DSGVO).',
          {
            todo: 'Prüfen und angeben, welche Felder der vorgeschaltete Reverse Proxy (Traefik in Dokploy) protokolliert und ob IP-Adressen gekürzt werden.',
          },
          { h3: '4.2 Konto und Anmeldung' },
          'Für dein Konto verarbeiten wir deine Kontodaten, um dir den Dienst bereitzustellen (Art. 6 Abs. 1 lit. b DSGVO). Du kannst dich mit E-Mail und Passwort anmelden, in der Web-App auch per Anmeldelink. Je nach Freischaltung bieten Web-App und iPhone-App außerdem die Anmeldung mit Google und „Mit Apple anmelden“ an. Dabei erhalten wir die Daten, die der Anbieter mit deiner Zustimmung übermittelt.',
          'Per E-Mail schicken wir dir die Bestätigung deiner Registrierung und Anmeldelinks. Den Versand übernimmt ein E-Mail-Dienstleister (Abschnitt 6).',
          'Wenn wir bei „Mit Apple anmelden“ ein Token von Apple erhalten, speichern wir es verschlüsselt, um die Verknüpfung mit Apple bei der Löschung deines Kontos zu widerrufen. Liegt kein solches Token vor, bitten wir dich vor der Löschung, dich noch einmal mit Apple anzumelden.',
          { h3: '4.3 Schutz vor Missbrauch bei der Anmeldung' },
          'Bei Registrierung und Anmeldung in der Web-App und bei der Anmeldung mit Passwort in der iPhone-App nutzen wir Cloudflare Turnstile, um automatisierte Anmeldeversuche (Bots) abzuwehren. Dafür wird ein Skript von Cloudflare geladen, in der iPhone-App in einer Ansicht, die nichts dauerhaft speichert. Turnstile liest dabei technische Signale aus, etwa deine IP-Adresse, den TLS-Fingerabdruck, die Browserkennung (User-Agent) und Merkmale des Browsers, und kann dafür auch Informationen auf deinem Gerät speichern oder auslesen. Eingaben in Formularfelder liest Turnstile nach Angaben von Cloudflare nicht. Rechtsgrundlage ist unser berechtigtes Interesse an der Sicherheit des Dienstes (Art. 6 Abs. 1 lit. f DSGVO). Da diese Signale nach Angaben von Cloudflare für die Erkennung von Bots unbedingt erforderlich sind, ist für einen Zugriff auf dein Gerät keine Einwilligung nötig (§ 25 Abs. 2 Nr. 2 TDDDG).',
          'Für die Bot-Abwehr ist Cloudflare unser Auftragsverarbeiter. Cloudflare nutzt die Signale nach eigenen Angaben außerdem in eigener Verantwortung, um die Bot-Erkennung zu verbessern, gestützt auf sein berechtigtes Interesse, nicht aber, um Personen zu identifizieren, Profile zu bilden oder Werbung auszuspielen. Einzelheiten: Turnstile-Datenschutzzusatz von Cloudflare (cloudflare.com/turnstile-privacy-policy).',
          { h3: '4.4 Profil' },
          'Deine Profildaten nutzen wir, um den Dienst an dich anzupassen (Art. 6 Abs. 1 lit. b DSGVO). Die Körpergröße nehmen wir nur an, solange deine Einwilligung für Gesundheitsdaten aktiv ist (Abschnitt 4.5).',
          {
            todo: 'In der Rechtsprüfung (G1.5) festlegen, ob weitere Profilfelder (z. B. Geburtsdatum, Geschlecht, Ziel „Abnehmen“) als Gesundheitsdaten gelten.',
          },
          { h3: '4.5 Gesundheitsdaten' },
          'Gesundheitsdaten nehmen wir nur mit deiner ausdrücklichen Einwilligung an (Art. 9 Abs. 2 lit. a DSGVO in Verbindung mit Art. 6 Abs. 1 lit. a DSGVO). Die Einwilligung fragen wir im Onboarding und im Profil getrennt von allen anderen Entscheidungen ab. Ohne diese Einwilligung kannst du dein Konto nutzen, aber keine Gesundheitsdaten eingeben.',
          'Du kannst die Einwilligung jederzeit im Profil widerrufen. Ab dem Widerruf nehmen wir keine neuen Gesundheitsdaten mehr an. Bereits gespeicherte Gesundheitsdaten (derzeit deine Körpergröße) bleiben gespeichert, und wir zeigen sie dir weiter in deinem Profil an. Du kannst sie dort jederzeit entfernen, sie exportieren oder mit deinem Konto löschen. Die Rechtmäßigkeit der Verarbeitung bis zum Widerruf bleibt unberührt.',
          {
            todo: 'Beschreiben, sobald umgesetzt (#212): bis dahin bleiben gespeicherte Gesundheitsdaten nach dem Widerruf bestehen. Geplant sind die Sperre jeder weiteren Verarbeitung und Löschung der Gesundheitsdaten nach einer Frist von 30 Tagen, sofern keine erneute Einwilligung erfolgt.',
          },
          { h3: '4.6 KI-Funktionen' },
          'KI-Funktionen sind optional. Für jede Funktion fragen wir eine eigene Einwilligung ab: KI für Ernährung und KI für Training. Du kannst diese Einwilligungen schon heute erteilen und widerrufen. Die KI-Funktionen selbst sind noch nicht verfügbar, und Enduva gibt derzeit keine Daten an einen KI-Anbieter weiter.',
          'Sobald es KI-Funktionen gibt, werden Daten nur dann an einen KI-Anbieter gehen, wenn sowohl die KI-Einwilligung für die jeweilige Funktion als auch die Einwilligung für Gesundheitsdaten aktiv ist. Rechtsgrundlage wird deine ausdrückliche Einwilligung sein (Art. 9 Abs. 2 lit. a und Art. 6 Abs. 1 lit. a DSGVO).',
          {
            todo: 'Vor dem Start der KI-Funktionen (1.8) ergänzen: Anbieter (geplant: OpenAI), übermittelte Daten je Funktion, Auftragsverarbeitungsvertrag, Speicherdauer beim Anbieter, Verarbeitungsregion, Übermittlungsgrundlage, Verzicht auf Training mit deinen Daten und Löschfrist für Mahlzeitenfotos.',
          },
          { h3: '4.7 Einwilligungen und Löschvermerke' },
          'Jede Einwilligung speichern wir mit Zweck, Textversion, Zeitpunkt und App, ebenso einen Widerruf. So können wir nachweisen, dass du eingewilligt hast (Art. 6 Abs. 1 lit. c in Verbindung mit Art. 7 Abs. 1 DSGVO). Wenn du dein Konto löschst, behalten wir einen Löschvermerk (deine interne Kennung und den Zeitpunkt), damit die Löschung vollständig ausgeführt und nachgewiesen werden kann (Art. 6 Abs. 1 lit. c und f DSGVO).',
          {
            todo: 'Beschreiben, sobald umgesetzt (G1.3, G1.4): Datenschutzprotokoll außerhalb der Hauptdatenbank und dessen erneute Anwendung nach einer Wiederherstellung aus Sicherungen.',
          },
          { h3: '4.8 Fehlerberichte und Protokolle' },
          'Um Fehler zu finden und den Dienst sicher zu betreiben, verarbeiten wir technische Daten (Art. 6 Abs. 1 lit. f DSGVO):',
          {
            list: [
              'Fehlerberichte erfassen wir mit GlitchTip, das wir selbst auf unserem Server betreiben. Bevor Schnittstelle und Web-App einen Bericht senden, entfernen sie alles außer technischen Angaben: Fehlertyp, Programmstelle, Anfragemethode und -pfad, eine Anfrage-Kennung und deine interne Nutzerkennung (nie deine E-Mail-Adresse). Fehlermeldungstexte, Anfrageinhalte und deine IP-Adresse werden nicht mitgeschickt. Fehler aus deinem Browser laufen über unseren eigenen Server. Beim Empfang kann GlitchTip die IP-Adresse aus der Verbindung übernehmen; es speichert sie dann nur gekürzt (letzter Block auf 0 gesetzt). Fehlerberichte werden nach 30 Tagen gelöscht.',
              'Die Schnittstelle protokolliert je Anfrage nur Anfrage-Kennung, Methode, Routenmuster und Statuscode, ohne IP-Adresse, Header oder Inhalte.',
              'Der Webserver der Website führt kein Zugriffsprotokoll.',
              'Server-Protokolle werden nach 7 Tagen gelöscht.',
            ],
          },
          { h3: '4.9 Kontakt per E-Mail' },
          'Wenn du uns schreibst, verarbeiten wir deine Angaben, um deine Anfrage zu beantworten (Art. 6 Abs. 1 lit. b DSGVO bei Fragen zu deinem Konto, sonst Art. 6 Abs. 1 lit. f DSGVO).',
        ],
      },
      {
        id: 'cookies',
        title: '5. Cookies und Speicherung auf deinem Gerät',
        blocks: [
          'Die Website enduva.de setzt keine Cookies und nutzt keinen lokalen Speicher. Die Web-App setzt nur Cookies, die für den Dienst technisch erforderlich sind (§ 25 Abs. 2 Nr. 2 TDDDG). Wir nutzen keine Analyse-, Tracking- oder Werbe-Cookies. Die Anmelde-Cookies sind nur für unseren Server lesbar (HttpOnly) und tragen das Präfix „__Host-“.',
          {
            facts: [
              ['__Host-enduva-session-a, __Host-enduva-session-b', 'Deine Anmeldesitzung (bis zu 30 Tage).'],
              ['__Host-enduva-login', 'Welche Anmeldesitzung gerade aktiv ist (bis zu 30 Tage).'],
              ['__Host-enduva-ended-a, __Host-enduva-ended-b', 'Vermerkt eine Abmeldung (bis zu 30 Tage).'],
              ['__Host-enduva-oauth', 'Sichert die Anmeldung mit Google oder Apple ab (10 Minuten).'],
              [
                '__Host-enduva-apple',
                'Sichert die erneute Anmeldung mit Apple vor einer Kontolöschung ab (10 Minuten).',
              ],
              ['enduva-locale', 'Merkt sich die gewählte Sprache (400 Tage).'],
            ],
          },
          'Die iPhone-App speichert deine Anmeldung im Schlüsselbund des Geräts und entfernt sie beim Abmelden.',
        ],
      },
      {
        id: 'recipients',
        title: '6. Empfänger und Dienstleister',
        blocks: [
          'Wir verkaufen deine Daten nicht und geben sie nicht für Werbung weiter. Für den Betrieb nutzen wir die folgenden Dienstleister. Mit allen, die in unserem Auftrag tätig sind, haben wir Verträge zur Auftragsverarbeitung nach Art. 28 DSGVO geschlossen.',
          {
            facts: [
              [
                'Supabase (Datenbank, Anmeldung, Dateispeicher)',
                'Supabase, Inc., USA; unser Projekt liegt in der Region eu-west-1 (AWS, Irland).',
              ],
              [
                'Server für Website, Web-App, Schnittstelle und Fehlerberichte',
                'Hetzner Online GmbH, Deutschland; Rechenzentren in Nürnberg und Falkenstein.',
              ],
              ['Resend (E-Mail-Versand)', 'Resend (Plus Five Five, Inc.), USA; Versand über die Region Irland (EU).'],
              ['Cloudflare Turnstile (Schutz vor Bots)', 'Cloudflare, Inc., USA.'],
              ['Google (nur bei Anmeldung mit Google)', 'Google Ireland Limited, Irland.'],
              ['Apple (nur bei „Mit Apple anmelden“)', 'Apple Distribution International Ltd., Irland.'],
            ],
          },
          'Bei der Anmeldung über Google oder Apple verarbeitet der jeweilige Anbieter deine Daten auch in eigener Verantwortung nach seinen Datenschutzbestimmungen.',
          {
            todo: 'Ergänzen, sobald im Einsatz: Sicherungsspeicher bei Hetzner (Nürnberg und Falkenstein) und KI-Anbieter (1.8).',
          },
        ],
      },
      {
        id: 'transfers',
        title: '7. Übermittlung in Drittländer',
        blocks: [
          'Supabase, Resend und Cloudflare haben ihren Sitz in den USA. Cloudflare stützt Übermittlungen in die USA nach eigenen Angaben auf seine Zertifizierung nach dem Datenschutzrahmen EU–USA (Art. 45 DSGVO) und hilfsweise auf Standardvertragsklauseln (Art. 46 DSGVO).',
          {
            todo: 'Für Supabase und Resend prüfen und angeben, ob Daten in die USA übermittelt werden oder von dort zugreifbar sind und auf welcher Grundlage (Datenschutzrahmen EU–USA, Art. 45 DSGVO, oder Standardvertragsklauseln, Art. 46 DSGVO).',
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
                'Du kannst dein Konto in der Web-App und in der iPhone-App löschen. Ab diesem Zeitpunkt ist es gesperrt. Danach löschen wir automatisch dein Anmeldekonto, deine Profil- und Einwilligungsdaten, deine Dateien und offene Aufträge und widerrufen eine gespeicherte Verknüpfung mit „Mit Apple anmelden“. Nur der Löschvermerk (Abschnitt 4.7) bleibt.',
              ],
              ['Gesundheitsdaten nach Widerruf', 'Derzeit bis du sie im Profil entfernst oder dein Konto löschst.'],
              [
                'Datenexport',
                'Die Exportdatei steht nach ihrer Erstellung 24 Stunden zum Herunterladen bereit. Danach wird sie gesperrt und von einer automatischen Bereinigung gelöscht.',
              ],
              ['Fehlerberichte', '30 Tage.'],
              [
                'Sicherungen',
                {
                  todo: 'Angeben, sobald eingerichtet (Supabase-Sicherungen ab G1, eigene verschlüsselte Sicherungen bei Hetzner geplant), mit Frist und Umgang mit Löschungen bei einer Wiederherstellung.',
                },
              ],
              ['Einwilligungsnachweise', 'Derzeit bis zur Löschung deines Kontos; sie werden mit dem Konto gelöscht.'],
              [
                'Löschvermerke',
                'Solange Sicherungen existieren, aus denen deine Daten wiederhergestellt werden könnten (siehe Sicherungen).',
              ],
              ['Server-Protokolle', '7 Tage.'],
            ],
          },
          {
            todo: 'Aufbewahrung der Einwilligungsnachweise für die Dauer des Kontos und 3 Jahre nach der Löschung (regelmäßige Verjährungsfrist) wird vor G1 umgesetzt (#282); dann die Zeile „Einwilligungsnachweise“ anpassen.',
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
              'Löschung (Art. 17 DSGVO), direkt über „Konto löschen“ in der Web-App oder der iPhone-App,',
              'Einschränkung der Verarbeitung (Art. 18 DSGVO),',
              'Datenübertragbarkeit (Art. 20 DSGVO), direkt über den Datenexport in der Web-App (ZIP-Datei mit deinen Daten im JSON-Format und deinen Dateien),',
              'Widerspruch gegen Verarbeitungen auf Grundlage berechtigter Interessen (Art. 21 DSGVO),',
              'Widerruf erteilter Einwilligungen mit Wirkung für die Zukunft (Art. 7 Abs. 3 DSGVO), jederzeit im Profil.',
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
          'Wir treffen keine automatisierten Entscheidungen, die dir gegenüber rechtliche Wirkung entfalten oder dich in ähnlicher Weise erheblich beeinträchtigen (Art. 22 DSGVO), und wir erstellen keine Profile für Werbezwecke.',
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
          'Wir übertragen Daten nur verschlüsselt (TLS), speichern Dateien in privaten Speicherbereichen, die nur unsere Schnittstelle nach einer Berechtigungsprüfung ausliefert, und trennen die Daten verschiedener Nutzer in der Datenbank auch technisch.',
        ],
      },
      {
        id: 'age',
        title: '13. Mindestalter',
        blocks: [
          'Enduva richtet sich an Personen ab 16 Jahren. Wer jünger ist, darf kein Konto anlegen und keine Einwilligung erteilen (Art. 8 DSGVO).',
        ],
      },
      {
        id: 'changes',
        title: '14. Änderungen',
        blocks: [
          'Wir passen diese Erklärung an, wenn sich der Dienst oder die Rechtslage ändert. Ändert sich der Inhalt einer Einwilligung wesentlich, fragen wir dich erneut.',
        ],
      },
    ],
  },
  en: {
    asOf: 'As of: 8 December 2026. The German version is authoritative.',
    lead: 'What data Enduva processes, why, on which legal basis, for how long, and what your rights are.',
    description:
      'Privacy policy of Enduva: controller, purposes and legal bases, health data, consents, recipients, retention and your rights.',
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
            ],
          },
          'You can reach us at the same address with privacy questions. We have not appointed a data protection officer.',
        ],
      },
      {
        id: 'scope',
        title: '2. Scope and current status',
        blocks: [
          'This policy covers the enduva.de website, the web app at app.enduva.de, the API at api.enduva.de and the Enduva apps for iPhone and Apple Watch.',
          'Enduva is in development. Public sign-up is not open yet, and until we are cleared for real data we only use test accounts with made-up data. This policy describes what Enduva does today. The Apple Watch app does not process any user data yet.',
          {
            todo: 'Describe planned features once they are available: workouts and the Apple Health import (1.3a), FIT/GPX import, sync with a device list and offline storage, food diary (1.7), AI features (1.8), maps, public share links (1.10), profile picture.',
          },
        ],
      },
      {
        id: 'categories',
        title: '3. What data we process',
        blocks: [
          {
            list: [
              'Account data: email address, password (only as a hash at our sign-in service), sign-in method, your plan and, for Google or Apple sign-in, the identifier and email address the provider passes on.',
              'Profile data and settings: display name, date of birth, sex, height, training goals (e.g. endurance, strength, weight loss), language, time zone, whether you completed onboarding, and your app settings (e.g. appearance and first day of the week).',
              'Health data, which we accept only with your consent (section 4.5): the height in your profile; body data such as weight, body fat percentage and body circumferences (e.g. waist, hips) that you enter or take over from Apple Health; your workouts (see "Training data"); your food diary with foods, amounts, nutrients, meal and day, and your water entries; your nutrition goal (e.g. weight loss, pace, activity level, protein and fat share). We calculate your daily energy and nutrient targets from this data on each request and do not store them.',
              'Medication periods, e.g. for GLP-1 medication: substance, dose, dosing interval (daily or weekly), period and the effect on your daily energy target that you set yourself (none, a fixed kcal value or a percentage). We use them only to adjust your energy target and give no medical advice. They are health data (Art. 9 GDPR): you can add and change them only with your health-data consent (section 4.5), and view and delete them without it.',
              'Training data: endurance activities with sport, time, duration, distance, elevation gain, heart rate, speed, cadence, power, energy expenditure, perceived exertion, title and notes, and for recordings with GPS also the route; strength workouts with exercises, sets, weights and repetitions; VO2max readings. They come from Apple Health, from FIT, GPX or TCX files you upload (we keep the original file), from Hevy or from your own input. Strength workouts you record with the iPhone or Apple Watch app are also saved to Apple Health if you allow the app to do so. From this data we calculate training load, fitness and fatigue trends, VO2max estimates, heart rate and pace thresholds, and best efforts.',
              'Training routines and custom exercises, custom foods and favourites that you create.',
              'Photos for the AI features: meal photos and photos of nutrition labels. We store them only briefly in private storage. To read a photo, we load it from there, remove its metadata (e.g. where and when it was taken) and only then send it to the AI. We delete it right after it has been read. A photo that is not read is deleted by an hourly cleanup once it is older than 3 hours, so at the latest after 4 hours.',
              'AI results: analyses of your activities; for meal recognition, your description, the recognised foods, follow-up questions and your answers; and for each AI call a usage record (feature, model, number of tokens, no content).',
              'Hevy connection: your Hevy API key (stored only encrypted), the sync status and which Hevy workouts and exercise templates became which entries in Enduva.',
              'Shares and privacy zones: public links you use to share single activities (optionally with route and heart rate), and zones (centre and radius, e.g. around your home) that we hide on shared routes.',
              'Consents: which consent you gave when, in which text version and through which app, and when you withdrew it.',
              'Technical data: sign-in sessions, your devices (type, name, last active), sync operations, error reports and server logs (section 4.8).',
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
          "The website is a static site. It sets no cookies, uses no local storage, embeds no third-party content and loads fonts and images from our own server. The website's web server keeps no access log. To deliver the page, our server processes technically necessary data such as your IP address. Server logs are deleted after 7 days. The legal basis is our legitimate interest in secure operation (Art. 6(1)(f) GDPR).",
          {
            todo: 'Check and state which fields the reverse proxy in front (Traefik in Dokploy) logs and whether IP addresses are truncated.',
          },
          { h3: '4.2 Account and sign-in' },
          'We process your account data to provide the service to you (Art. 6(1)(b) GDPR). You can sign in with email and password, and in the web app also with a sign-in link. Depending on what is enabled, the web app and the iPhone app also offer sign-in with Google and Sign in with Apple. We then receive the data the provider passes on with your agreement.',
          'By email we send you the confirmation of your sign-up and sign-in links. An email service provider handles the delivery (section 6).',
          'If we receive a token from Apple with Sign in with Apple, we store it encrypted to revoke the link with Apple when you delete your account. If there is no such token, we ask you to sign in with Apple once more before the deletion.',
          { h3: '4.3 Protection against abuse at sign-in' },
          'At sign-up and sign-in in the web app and at password sign-in in the iPhone app, we use Cloudflare Turnstile to fend off automated sign-in attempts (bots). This loads a script from Cloudflare; in the iPhone app it runs in a view that stores nothing permanently. Turnstile reads technical signals such as your IP address, the TLS fingerprint, the browser identifier (user agent) and browser characteristics, and may store or read information on your device for this. According to Cloudflare, Turnstile does not read what you type into form fields. The legal basis is our legitimate interest in the security of the service (Art. 6(1)(f) GDPR). As these signals are, according to Cloudflare, strictly necessary to detect bots, accessing your device needs no consent (§ 25(2) no. 2 TDDDG).',
          "For bot protection, Cloudflare is our processor. According to Cloudflare, it also uses the signals under its own responsibility to improve its bot detection, based on its legitimate interest, but not to identify individuals, build profiles or show advertising. Details: Cloudflare's Turnstile Privacy Addendum (cloudflare.com/turnstile-privacy-policy).",
          { h3: '4.4 Profile' },
          'We use your profile data to tailor the service to you (Art. 6(1)(b) GDPR). We accept your height only while your health-data consent is active (section 4.5).',
          {
            todo: 'In the legal review (G1.5), decide whether more profile fields (e.g. date of birth, sex, the "weight loss" goal) count as health data.',
          },
          { h3: '4.5 Health data' },
          'We accept health data only with your explicit consent (Art. 9(2)(a) GDPR together with Art. 6(1)(a) GDPR). We ask for it in onboarding and in your profile, separately from every other decision. Without this consent you can use your account, but you cannot enter health data.',
          'You can withdraw your consent at any time in your profile. From then on we accept no new health data. Health data already stored (currently your height) stays stored, and we keep showing it to you in your profile. You can remove it there at any time, export it or delete it with your account. Withdrawal does not affect the lawfulness of processing before it.',
          {
            todo: 'Describe once built (#212): until then, stored health data remains after withdrawal. Planned are blocking any further processing and deleting the health data after a 30-day period unless you consent again.',
          },
          { h3: '4.6 AI features' },
          'The AI features are optional. We ask for a separate consent for each feature: AI for nutrition and AI for training. You can already give and withdraw these consents today. The AI features themselves are not available yet, and Enduva currently passes no data to an AI provider.',
          'Once there are AI features, data will go to an AI provider only while both the AI consent for that feature and the health-data consent are active. The legal basis will be your explicit consent (Art. 9(2)(a) and Art. 6(1)(a) GDPR).',
          {
            todo: "Before the AI features launch (1.8), add: the provider (planned: OpenAI), the data sent per feature, the data processing agreement, the provider's retention, the processing region, the transfer basis, that your data is not used for training, and the deletion period for meal photos.",
          },
          { h3: '4.7 Consents and deletion records' },
          'We store every consent with its purpose, text version, time and app, and likewise every withdrawal. This lets us prove that you consented (Art. 6(1)(c) together with Art. 7(1) GDPR). When you delete your account, we keep a deletion record (your internal identifier and the time) so that the deletion can be carried out completely and proven (Art. 6(1)(c) and (f) GDPR).',
          {
            todo: 'Describe once built (G1.3, G1.4): the privacy event log outside the main database and re-applying it after a restore from backups.',
          },
          { h3: '4.8 Error reports and logs' },
          'To find errors and run the service securely, we process technical data (Art. 6(1)(f) GDPR):',
          {
            list: [
              'We collect error reports with GlitchTip, which we run ourselves on our server. Before the API and the web app send a report, they remove everything except technical details: the error type, the code location, the request method and path, a request ID and your internal user ID (never your email address). Error message texts, request content and your IP address are not sent. Errors from your browser go through our own server. On receipt, GlitchTip may take the IP address from the connection; it then stores it only truncated (last block set to 0). Error reports are deleted after 30 days.',
              'The API logs only the request ID, method, route pattern and status code of each request, without IP address, headers or content.',
              "The website's web server keeps no access log.",
              'Server logs are deleted after 7 days.',
            ],
          },
          { h3: '4.9 Contact by email' },
          'When you write to us, we process your details to answer your request (Art. 6(1)(b) GDPR for questions about your account, otherwise Art. 6(1)(f) GDPR).',
        ],
      },
      {
        id: 'cookies',
        title: '5. Cookies and storage on your device',
        blocks: [
          'The enduva.de website sets no cookies and uses no local storage. The web app sets only cookies that are technically necessary for the service (§ 25(2) no. 2 TDDDG). We use no analytics, tracking or advertising cookies. The sign-in cookies are readable only by our server (HttpOnly) and carry the "__Host-" prefix.',
          {
            facts: [
              ['__Host-enduva-session-a, __Host-enduva-session-b', 'Your sign-in session (up to 30 days).'],
              ['__Host-enduva-login', 'Which sign-in session is active (up to 30 days).'],
              ['__Host-enduva-ended-a, __Host-enduva-ended-b', 'Records a sign-out (up to 30 days).'],
              ['__Host-enduva-oauth', 'Secures the sign-in with Google or Apple (10 minutes).'],
              ['__Host-enduva-apple', 'Secures signing in with Apple again before an account deletion (10 minutes).'],
              ['enduva-locale', 'Remembers the language you chose (400 days).'],
            ],
          },
          'The iPhone app stores your sign-in in the device keychain and removes it when you sign out.',
        ],
      },
      {
        id: 'recipients',
        title: '6. Recipients and service providers',
        blocks: [
          'We do not sell your data or pass it on for advertising. We use the following service providers to run Enduva. With all of them that act on our behalf, we have concluded data processing agreements under Art. 28 GDPR.',
          {
            facts: [
              [
                'Supabase (database, sign-in, file storage)',
                'Supabase, Inc., USA; our project is in the eu-west-1 region (AWS, Ireland).',
              ],
              [
                'Server for the website, web app, API and error reports',
                'Hetzner Online GmbH, Germany; data centres in Nuremberg and Falkenstein.',
              ],
              [
                'Resend (email delivery)',
                'Resend (Plus Five Five, Inc.), USA; sending through the Ireland region (EU).',
              ],
              ['Cloudflare Turnstile (bot protection)', 'Cloudflare, Inc., USA.'],
              ['Google (only for sign-in with Google)', 'Google Ireland Limited, Ireland.'],
              ['Apple (only for Sign in with Apple)', 'Apple Distribution International Ltd., Ireland.'],
            ],
          },
          'For sign-in through Google or Apple, the provider also processes your data under its own responsibility and privacy terms.',
          {
            todo: 'Add once in use: the backup storage at Hetzner (Nuremberg and Falkenstein) and the AI provider (1.8).',
          },
        ],
      },
      {
        id: 'transfers',
        title: '7. Transfers to third countries',
        blocks: [
          'Supabase, Resend and Cloudflare are based in the USA. According to Cloudflare, it bases transfers to the USA on its certification under the EU–US Data Privacy Framework (Art. 45 GDPR) and, as a fallback, on standard contractual clauses (Art. 46 GDPR).',
          {
            todo: 'For Supabase and Resend, check and state whether data is transferred to the USA or can be accessed from there, and on which basis (EU–US Data Privacy Framework, Art. 45 GDPR, or standard contractual clauses, Art. 46 GDPR).',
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
                'You can delete your account in the web app and in the iPhone app. From that moment it is locked. We then automatically delete your sign-in account, your profile and consent data, your files and pending jobs, and revoke a stored Sign in with Apple link. Only the deletion record (section 4.7) remains.',
              ],
              ['Health data after withdrawal', 'Currently until you change it in your profile or delete your account.'],
              [
                'Data export',
                'The export file is available for download for 24 hours after it is created. After that it is locked and deleted by an automatic cleanup.',
              ],
              ['Error reports', '30 days.'],
              [
                'Backups',
                {
                  todo: 'State once set up (Supabase backups from G1, own encrypted backups at Hetzner planned), with the period and how deletions are handled on a restore.',
                },
              ],
              ['Consent records', 'Currently until your account is deleted; they are deleted with the account.'],
              ['Deletion records', 'As long as backups exist from which your data could be restored (see backups).'],
              ['Server logs', '7 days.'],
            ],
          },
          {
            todo: 'Keeping consent records for the account lifetime and 3 years after deletion (regular limitation period) is being implemented before G1 (#282); then update the "Consent records" row.',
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
              'erasure (Art. 17 GDPR), directly through "Delete account" in the web app or the iPhone app,',
              'restriction of processing (Art. 18 GDPR),',
              'data portability (Art. 20 GDPR), directly through the data export in the web app (a ZIP file with your data as JSON and your files),',
              'object to processing based on legitimate interests (Art. 21 GDPR),',
              'withdraw consents with effect for the future (Art. 7(3) GDPR), at any time in your profile.',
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
          'We make no automated decisions that produce legal effects concerning you or similarly significantly affect you (Art. 22 GDPR), and we do not build profiles for advertising.',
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
          "We transfer data only encrypted (TLS), keep files in private storage that only our API serves after an authorisation check, and also separate different users' data technically in the database.",
        ],
      },
      {
        id: 'age',
        title: '13. Minimum age',
        blocks: [
          'Enduva is meant for people aged 16 and over. Anyone younger may not create an account or give consent (Art. 8 GDPR).',
        ],
      },
      {
        id: 'changes',
        title: '14. Changes',
        blocks: [
          'We update this policy when the service or the law changes. If the content of a consent changes materially, we ask you again.',
        ],
      },
    ],
  },
};
