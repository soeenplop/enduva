// AI and medical disclaimer. DRAFT for owner review (G1.1): legal texts are owner-only decisions.
import type { LegalTexts } from './types';

export const disclaimer: LegalTexts = {
  de: {
    draft: true,
    asOf: 'Stand: Entwurf vom 30. November 2026',
    lead: 'Was Enduva ist, was es nicht ist, und warum du KI-Antworten immer selbst prüfen solltest.',
    description:
      'KI- und Medizin-Hinweis von Enduva: keine medizinische Beratung, KI-Ausgaben können fehlerhaft sein, im Zweifel ärztlichen Rat einholen.',
    sections: [
      {
        id: 'no-advice',
        title: 'Keine medizinische Beratung',
        blocks: [
          'Enduva hilft dir, Training und Ernährung zu planen und festzuhalten. Enduva ist kein Medizinprodukt, stellt keine Diagnosen, empfiehlt keine Behandlungen und ersetzt keine Ärztin und keinen Arzt.',
          'Werte, die Enduva berechnet oder anzeigt, künftig etwa Trainingsbelastung, Herzfrequenzzonen, Kalorienziele und Nährwerte, sind Schätzungen. Sie beruhen auf allgemeinen Formeln, auf den Daten deiner Geräte und auf Lebensmitteldatenbanken und können ungenau sein.',
        ],
      },
      {
        id: 'ai',
        title: 'KI-Ausgaben können falsch sein',
        blocks: [
          'Die geplanten, optionalen KI-Funktionen (Trainingspläne, Analysen, Chat-Coach, Erfassung von Mahlzeiten per Foto oder Freitext) werden ihre Antworten automatisch mit einem Sprachmodell erzeugen. Solche Antworten können unvollständig, veraltet oder schlicht falsch sein, auch wenn sie überzeugend klingen. Prüfe sie, bevor du dich danach richtest, und übernimm geschätzte Nährwerte nur, wenn sie plausibel sind.',
          'Die KI wird nur die Daten kennen, die du ihr freigibst. Sie kennt weder deine Krankengeschichte noch deine aktuelle Verfassung.',
          {
            todo: 'Die KI-Funktionen sind noch nicht verfügbar; diesen Abschnitt vor ihrem Start (Aufgabe 1.8) mit den tatsächlichen Funktionen abgleichen.',
          },
        ],
      },
      {
        id: 'doctor',
        title: 'Sprich mit einer Ärztin oder einem Arzt',
        blocks: [
          'Hol dir ärztlichen Rat, bevor du ein neues oder deutlich intensiveres Training beginnst oder deine Ernährung stark umstellst, insbesondere wenn',
          {
            list: [
              'du eine Vorerkrankung hast, etwa des Herzens, des Kreislaufs oder des Stoffwechsels,',
              'du Medikamente nimmst, schwanger bist oder eine Essstörung hattest oder hast,',
              'du längere Zeit nicht trainiert hast.',
            ],
          },
          'Brich das Training ab, wenn du Schmerzen in der Brust, Atemnot, Schwindel oder andere ungewöhnliche Beschwerden hast. Im Notfall wähle 112.',
        ],
      },
      {
        id: 'responsibility',
        title: 'Deine Verantwortung',
        blocks: [
          'Du entscheidest selbst, ob und wie du Vorschläge von Enduva umsetzt. Hör auf deinen Körper, und richte dich nicht allein nach einer App. Die Haftung regeln die Nutzungsbedingungen.',
        ],
      },
    ],
  },
  en: {
    draft: true,
    asOf: 'As of: draft of 30 November 2026. The German version is authoritative.',
    lead: 'What Enduva is, what it is not, and why you should always check AI answers yourself.',
    description:
      'AI and medical disclaimer of Enduva: no medical advice, AI output can be wrong, ask a doctor if in doubt.',
    sections: [
      {
        id: 'no-advice',
        title: 'No medical advice',
        blocks: [
          'Enduva helps you plan and log your training and nutrition. Enduva is not a medical device, makes no diagnoses, recommends no treatments and does not replace a doctor.',
          "Values that Enduva calculates or shows, in future for example training load, heart rate zones, calorie targets and nutritional values, are estimates. They are based on general formulas, on your devices' data and on food databases, and can be inaccurate.",
        ],
      },
      {
        id: 'ai',
        title: 'AI output can be wrong',
        blocks: [
          'The planned, optional AI features (training plans, analyses, the chat coach, logging meals by photo or free text) will generate their answers automatically with a language model. Such answers can be incomplete, outdated or simply wrong, even when they sound convincing. Check them before you act on them, and accept estimated nutritional values only if they are plausible.',
          'The AI will only know the data you share with it. It knows neither your medical history nor how you are feeling right now.',
          {
            todo: 'The AI features are not available yet; align this section with the actual features before they launch (task 1.8).',
          },
        ],
      },
      {
        id: 'doctor',
        title: 'Talk to a doctor',
        blocks: [
          'Ask a doctor for advice before you start a new or much harder training programme or change your diet a lot, especially if',
          {
            list: [
              'you have a pre-existing condition, for example of the heart, circulation or metabolism,',
              'you take medication, are pregnant, or have or had an eating disorder,',
              'you have not trained for a long time.',
            ],
          },
          'Stop training if you have chest pain, shortness of breath, dizziness or other unusual symptoms. In an emergency, call 112.',
        ],
      },
      {
        id: 'responsibility',
        title: 'Your responsibility',
        blocks: [
          "You decide yourself whether and how you follow Enduva's suggestions. Listen to your body, and do not rely on an app alone. Liability is governed by the terms of use.",
        ],
      },
    ],
  },
};
