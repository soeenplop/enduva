// Terms of use. DRAFT for owner review (G1.1): legal texts are owner-only decisions, and the liability clauses need
// a legal review before G1.
import type { LegalTexts } from './types';

export const terms: LegalTexts = {
  de: {
    draft: true,
    asOf: 'Stand: Entwurf vom 30. November 2026',
    lead: 'Die Regeln für die Nutzung von Enduva während der Test- und Entwicklungsphase.',
    description:
      'Nutzungsbedingungen von Enduva: Testphase, keine medizinische Leistung, Verfügbarkeit, Haftung, Kündigung und anwendbares Recht.',
    sections: [
      {
        id: 'scope',
        title: '1. Geltungsbereich und Anbieter',
        blocks: [
          'Diese Bedingungen gelten für die Nutzung von Enduva (Web-App, iPhone- und Apple-Watch-App und die zugehörigen Dienste). Anbieter ist die binda UG (haftungsbeschränkt), Niedersachsenring 23, 48147 Münster (siehe Impressum).',
        ],
      },
      {
        id: 'beta',
        title: '2. Test- und Entwicklungsphase',
        blocks: [
          'Enduva ist in Entwicklung und wird derzeit nur in einer geschlossenen Testphase angeboten. Funktionen können sich ändern, fehlen oder fehlerhaft sein, und wir können Funktionen jederzeit anpassen oder einstellen. Die Teilnahme ist kostenlos.',
          {
            todo: 'Festlegen, wer an der Testphase teilnehmen darf (z. B. nur eingeladene Personen, TestFlight-Tester) und ob Enduva später kostenpflichtig wird. Dann um Preise, Zahlung und Widerrufsrecht ergänzen.',
          },
        ],
      },
      {
        id: 'account',
        title: '3. Konto',
        blocks: [
          'Für die Nutzung brauchst du ein Konto. Deine Angaben müssen zutreffen, und du hältst deine Zugangsdaten geheim. Pro Person ist ein Konto erlaubt.',
          { todo: 'Mindestalter festlegen (z. B. 16 Jahre) und mit der Datenschutzerklärung abstimmen.' },
        ],
      },
      {
        id: 'no-medical',
        title: '4. Keine medizinische Leistung',
        blocks: [
          'Enduva ist eine App für Training und Ernährung und kein Medizinprodukt. Enduva stellt keine Diagnosen, ersetzt keine ärztliche Beratung und ist nicht für Notfälle gedacht. Trainingspläne, Kalorienziele und KI-Antworten sind allgemeine Vorschläge, die fehlerhaft sein können. Einzelheiten stehen im KI- und Medizin-Hinweis.',
        ],
      },
      {
        id: 'use',
        title: '5. Zulässige Nutzung',
        blocks: [
          'Du nutzt Enduva nur für eigene, private Zwecke und im Rahmen der Gesetze. Nicht erlaubt ist insbesondere:',
          {
            list: [
              'den Dienst automatisiert abzufragen oder zu überlasten, Schutzmaßnahmen zu umgehen oder auf fremde Konten zuzugreifen,',
              'rechtswidrige Inhalte hochzuladen oder über öffentliche Freigabe-Links zu teilen,',
              'die KI-Funktionen zu missbrauchen, etwa um Nutzungsgrenzen zu umgehen.',
            ],
          },
          'Bei Verstößen können wir dein Konto sperren.',
        ],
      },
      {
        id: 'content',
        title: '6. Deine Inhalte',
        blocks: [
          'Deine Daten und Inhalte bleiben deine. Du räumst uns nur die Rechte ein, die wir brauchen, um den Dienst für dich zu betreiben, zum Beispiel um deine Daten zu speichern, zu synchronisieren und, wenn du es teilst, über einen Freigabe-Link anzuzeigen. Wie wir deine Daten verarbeiten, regelt die Datenschutzerklärung.',
        ],
      },
      {
        id: 'availability',
        title: '7. Verfügbarkeit',
        blocks: [
          'Wir bemühen uns um einen störungsfreien Betrieb, schulden während der Testphase aber keine bestimmte Verfügbarkeit. Wartung, Störungen oder Ausfälle von Dienstleistern können den Dienst unterbrechen. Exportiere wichtige Daten regelmäßig über den Datenexport.',
        ],
      },
      {
        id: 'liability',
        title: '8. Haftung',
        blocks: [
          'Wir haften unbeschränkt bei Vorsatz und grober Fahrlässigkeit, bei Verletzung von Leben, Körper oder Gesundheit und nach dem Produkthaftungsgesetz. Bei leicht fahrlässiger Verletzung einer wesentlichen Pflicht, auf deren Erfüllung du vertrauen darfst, haften wir nur für den vorhersehbaren, typischen Schaden. Im Übrigen ist die Haftung bei leichter Fahrlässigkeit ausgeschlossen.',
          {
            todo: 'Haftungsklausel rechtlich prüfen lassen (für einen kostenlosen Testbetrieb einer UG üblich, aber nicht geprüft), insbesondere für Datenverlust und für Schäden durch Training nach Vorschlägen der App.',
          },
        ],
      },
      {
        id: 'termination',
        title: '9. Kündigung und Kontolöschung',
        blocks: [
          'Du kannst die Nutzung jederzeit beenden, indem du dein Konto in den Einstellungen löschst. Deine Daten werden dann gelöscht, wie in der Datenschutzerklärung beschrieben. Exportiere sie vorher, wenn du sie behalten möchtest. Wir können die Nutzung mit einer Frist von zwei Wochen kündigen, etwa wenn wir die Testphase beenden, und aus wichtigem Grund (zum Beispiel bei schweren Verstößen) sofort. Bei einer Kündigung durch uns kannst du deine Daten vorher exportieren.',
          { todo: 'Kündigungsfrist von zwei Wochen bestätigen oder anpassen.' },
        ],
      },
      {
        id: 'changes',
        title: '10. Änderungen dieser Bedingungen',
        blocks: [
          'Wir können diese Bedingungen ändern, wenn der Dienst oder die Rechtslage es erfordert. Wesentliche Änderungen teilen wir dir vorher mit. Wenn du nicht einverstanden bist, kannst du dein Konto löschen.',
          { todo: 'Verfahren für Änderungen festlegen (Frist der Mitteilung, Widerspruchsmöglichkeit).' },
        ],
      },
      {
        id: 'law',
        title: '11. Anwendbares Recht',
        blocks: [
          'Es gilt das Recht der Bundesrepublik Deutschland unter Ausschluss des UN-Kaufrechts. Bist du Verbraucher mit gewöhnlichem Aufenthalt in einem anderen Staat, bleibt der Schutz durch die zwingenden Vorschriften dieses Staates unberührt.',
          'Sollte eine Bestimmung unwirksam sein, bleiben die übrigen Bestimmungen wirksam.',
        ],
      },
    ],
  },
  en: {
    draft: true,
    asOf: 'As of: draft of 30 November 2026. The German version is authoritative.',
    lead: 'The rules for using Enduva during the testing and development phase.',
    description:
      'Terms of use of Enduva: testing phase, no medical service, availability, liability, termination and governing law.',
    sections: [
      {
        id: 'scope',
        title: '1. Scope and provider',
        blocks: [
          'These terms apply to the use of Enduva (the web app, the iPhone and Apple Watch apps and the related services). The provider is binda UG (haftungsbeschränkt), Niedersachsenring 23, 48147 Münster, Germany (see the imprint).',
        ],
      },
      {
        id: 'beta',
        title: '2. Testing and development phase',
        blocks: [
          'Enduva is in development and is currently only offered in a closed testing phase. Features may change, be missing or contain errors, and we may adapt or discontinue features at any time. Taking part is free of charge.',
          {
            todo: 'Decide who may take part in the testing phase (e.g. invited people only, TestFlight testers) and whether Enduva will become paid later. Then add prices, payment and the right of withdrawal.',
          },
        ],
      },
      {
        id: 'account',
        title: '3. Account',
        blocks: [
          'You need an account to use Enduva. Your details must be correct, and you keep your sign-in details secret. One account per person is allowed.',
          { todo: 'Decide on a minimum age (e.g. 16) and align it with the privacy policy.' },
        ],
      },
      {
        id: 'no-medical',
        title: '4. No medical service',
        blocks: [
          'Enduva is an app for training and nutrition and is not a medical device. Enduva makes no diagnoses, does not replace medical advice and is not meant for emergencies. Training plans, calorie targets and AI answers are general suggestions that can be wrong. Details are in the AI and medical disclaimer.',
        ],
      },
      {
        id: 'use',
        title: '5. Permitted use',
        blocks: [
          'You use Enduva only for your own private purposes and within the law. In particular, you may not:',
          {
            list: [
              "query the service automatically or overload it, circumvent protective measures or access other people's accounts,",
              'upload unlawful content or share it through public share links,',
              'misuse the AI features, for example to get around usage limits.',
            ],
          },
          'If you break these rules, we may lock your account.',
        ],
      },
      {
        id: 'content',
        title: '6. Your content',
        blocks: [
          'Your data and content remain yours. You grant us only the rights we need to run the service for you, for example to store and sync your data and, if you share it, to show it through a share link. The privacy policy governs how we process your data.',
        ],
      },
      {
        id: 'availability',
        title: '7. Availability',
        blocks: [
          'We aim for smooth operation but owe no particular availability during the testing phase. Maintenance, faults or outages at service providers can interrupt the service. Export important data regularly through the data export.',
        ],
      },
      {
        id: 'liability',
        title: '8. Liability',
        blocks: [
          'We are liable without limitation for intent and gross negligence, for injury to life, body or health and under the Product Liability Act. For a slightly negligent breach of an essential obligation on whose fulfilment you may rely, we are liable only for the foreseeable, typical damage. Otherwise, liability for slight negligence is excluded.',
          {
            todo: "Have the liability clause legally reviewed (usual for a free test service of a UG, but not reviewed), in particular for data loss and for harm from training on the app's suggestions.",
          },
        ],
      },
      {
        id: 'termination',
        title: '9. Termination and account deletion',
        blocks: [
          "You can stop using Enduva at any time by deleting your account in the settings. Your data is then deleted as described in the privacy policy. Export it first if you want to keep it. We may terminate your use with two weeks' notice, for example when we end the testing phase, and immediately for good cause (for example serious breaches). If we terminate, you can export your data first.",
          { todo: 'Confirm or change the two-week notice period.' },
        ],
      },
      {
        id: 'changes',
        title: '10. Changes to these terms',
        blocks: [
          'We may change these terms when the service or the law requires it. We tell you about material changes in advance. If you do not agree, you can delete your account.',
          { todo: 'Decide on the change procedure (notice period, option to object).' },
        ],
      },
      {
        id: 'law',
        title: '11. Governing law',
        blocks: [
          "The law of the Federal Republic of Germany applies, excluding the UN Convention on Contracts for the International Sale of Goods. If you are a consumer habitually resident in another country, the protection of that country's mandatory provisions remains unaffected.",
          'If a provision is invalid, the remaining provisions stay valid.',
        ],
      },
    ],
  },
};
