// Imprint (§ 5 DDG, § 18 Abs. 2 MStV). DRAFT for owner review (G1.1): legal texts are owner-only decisions.
import type { LegalTexts } from './types';

const email = { text: 'hello@binda.one', href: 'mailto:hello@binda.one' };
/** Placeholder until the contact form exists (owner decision: the second contact channel is a contact form). */
const contactForm = {
  de: { text: 'Kontaktformular (folgt)', href: '#contact' },
  en: { text: 'Contact form (coming)', href: '#contact' },
};
const address = 'Niedersachsenring 23, 48147 Münster, Deutschland';
const addressEn = 'Niedersachsenring 23, 48147 Münster, Germany';

export const imprint: LegalTexts = {
  de: {
    draft: true,
    asOf: 'Stand: Entwurf vom 30. November 2026',
    lead: 'Anbieterkennzeichnung für die Website enduva.de, die Web-App und die Apps von Enduva.',
    description: 'Impressum von Enduva: Anbieter, Kontakt, Registereintrag und inhaltlich Verantwortlicher.',
    sections: [
      {
        id: 'provider',
        title: 'Angaben gemäß § 5 DDG',
        blocks: [
          {
            facts: [
              ['Anbieter', 'binda UG (haftungsbeschränkt)'],
              ['Anschrift', address],
              ['Vertreten durch', 'Sören Prilop, Geschäftsführer'],
              ['Registereintrag', 'Handelsregister B des Amtsgerichts Münster, HRB 18956'],
            ],
          },
        ],
      },
      {
        id: 'contact',
        title: 'Kontakt',
        blocks: [
          {
            facts: [
              ['E-Mail', email],
              ['Kontaktformular', contactForm.de],
            ],
          },
          { todo: 'Das Kontaktformular (#281) muss vor G1 live sein; dann den Platzhalter-Link ersetzen.' },
        ],
      },
      {
        id: 'responsible',
        title: 'Verantwortlich für den Inhalt nach § 18 Abs. 2 MStV',
        blocks: [{ facts: [['Name und Anschrift', `Sören Prilop, ${address}`]] }],
      },
      {
        id: 'disputes',
        title: 'Verbraucherstreitbeilegung',
        blocks: [
          'Wir sind nicht bereit und nicht verpflichtet, an Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle teilzunehmen.',
        ],
      },
      {
        id: 'liability',
        title: 'Haftung für Inhalte und Links',
        blocks: [
          'Wir erstellen die Inhalte dieser Website mit Sorgfalt, übernehmen aber keine Gewähr für ihre Richtigkeit, Vollständigkeit und Aktualität. Für Inhalte externer Websites, auf die wir verlinken, sind deren Betreiber verantwortlich. Werden uns Rechtsverletzungen bekannt, entfernen wir die betreffenden Inhalte oder Links umgehend.',
        ],
      },
      {
        id: 'source',
        title: 'Quellcode und Datenquellen',
        blocks: [
          'Der Quellcode von Enduva ist unter der Elastic License 2.0 (ELv2) einsehbar. Die genutzten Datensätze und ihre Lizenzen stehen auf der Seite „Datenquellen“.',
        ],
      },
    ],
  },
  en: {
    draft: true,
    asOf: 'As of: draft of 30 November 2026. The German version is authoritative.',
    lead: 'Provider identification for the enduva.de website, the web app and the Enduva apps.',
    description: 'Imprint of Enduva: provider, contact, commercial register entry and person responsible for content.',
    sections: [
      {
        id: 'provider',
        title: 'Information under § 5 DDG',
        blocks: [
          {
            facts: [
              ['Provider', 'binda UG (haftungsbeschränkt)'],
              ['Address', addressEn],
              ['Represented by', 'Sören Prilop, managing director'],
              ['Register entry', 'Commercial register B of the Local Court (Amtsgericht) of Münster, HRB 18956'],
            ],
          },
        ],
      },
      {
        id: 'contact',
        title: 'Contact',
        blocks: [
          {
            facts: [
              ['Email', email],
              ['Contact form', contactForm.en],
            ],
          },
          { todo: 'The contact form (#281) must be live before G1; then replace the placeholder link.' },
        ],
      },
      {
        id: 'responsible',
        title: 'Responsible for content under § 18 (2) MStV',
        blocks: [{ facts: [['Name and address', `Sören Prilop, ${addressEn}`]] }],
      },
      {
        id: 'disputes',
        title: 'Consumer dispute resolution',
        blocks: [
          'We are neither willing nor obliged to take part in dispute resolution proceedings before a consumer arbitration board.',
        ],
      },
      {
        id: 'liability',
        title: 'Liability for content and links',
        blocks: [
          'We prepare the content of this website with care but give no guarantee that it is correct, complete or up to date. The operators of external websites we link to are responsible for their content. If we learn of an infringement, we remove the content or link concerned without delay.',
        ],
      },
      {
        id: 'source',
        title: 'Source code and data sources',
        blocks: [
          'The source code of Enduva is available under the Elastic License 2.0 (ELv2). The datasets we use and their licences are listed on the "Data sources" page.',
        ],
      },
    ],
  },
};
