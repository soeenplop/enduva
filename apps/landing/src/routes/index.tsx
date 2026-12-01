import { createFileRoute } from '@tanstack/react-router';
import { repositoryUrl } from '../../site.mjs';
import heroImage from '../assets/hero-trail-run.jpg';
import hero1x from '../assets/hero-trail-run.webp';
import hero2x from '../assets/hero-trail-run@2x.webp';
import enduranceImage from '../assets/pillar-endurance.jpg';
import endurance1x from '../assets/pillar-endurance.webp';
import endurance2x from '../assets/pillar-endurance@2x.webp';
import strengthImage from '../assets/pillar-strength.jpg';
import strength1x from '../assets/pillar-strength.webp';
import strength2x from '../assets/pillar-strength@2x.webp';
import { Icon, type IconName } from '../components/Icon';
import { m } from '../paraglide/messages.js';
import { pageHead } from '../seo';

export const Route = createFileRoute('/')({
  head: () => pageHead({ path: '/', title: m.meta_home_title(), description: m.meta_home_description() }),
  component: Home,
});

const facts = [
  { id: 'pillars', value: m.hero_fact_pillars_value, label: m.hero_fact_pillars_label },
  { id: 'health', value: m.hero_fact_health_value, label: m.hero_fact_health_label },
  { id: 'consent', value: m.hero_fact_consent_value, label: m.hero_fact_consent_label },
] as const;

const example = [
  { id: 'run', label: m.example_run_label, value: m.example_run_value },
  { id: 'strength', label: m.example_strength_label, value: m.example_strength_value },
  { id: 'carbs', label: m.example_carbs_label, value: m.example_carbs_value },
] as const;

const imageCards = [
  {
    id: 'endurance',
    icon: 'bike',
    image: enduranceImage,
    srcSet: `${endurance1x} 1x, ${endurance2x} 2x`,
    alt: m.tour_endurance_image_alt,
    title: m.tour_endurance_title,
    body: m.tour_endurance_body,
  },
  {
    id: 'strength',
    icon: 'strength',
    image: strengthImage,
    srcSet: `${strength1x} 1x, ${strength2x} 2x`,
    alt: m.tour_strength_image_alt,
    title: m.tour_strength_title,
    body: m.tour_strength_body,
  },
] as const;

const platforms: readonly { id: string; icon: IconName; title: () => string; body: () => string; os: () => string }[] =
  [
    {
      id: 'web',
      icon: 'laptop',
      title: m.platform_web_title,
      body: m.platform_web_body,
      os: m.platform_web_requirement,
    },
    { id: 'iphone', icon: 'phone', title: m.platform_iphone_title, body: m.platform_iphone_body, os: () => 'iOS 27' },
    {
      id: 'watch',
      icon: 'watch',
      title: m.platform_watch_title,
      body: m.platform_watch_body,
      os: m.platform_watch_requirement,
    },
  ];

const faqs = [
  { id: 'feed', question: m.faq_feed_question, answer: m.faq_feed_answer },
  { id: 'food', question: m.faq_food_question, answer: m.faq_food_answer },
  { id: 'consent', question: m.faq_consent_question, answer: m.faq_consent_answer },
  { id: 'status', question: m.faq_status_question, answer: m.faq_status_answer },
] as const;

function TourCardTitle({ title, icon }: Readonly<{ title: string; icon: IconName }>) {
  return (
    <div className="tour-title">
      <h3>{title}</h3>
      <Icon name={icon} />
    </div>
  );
}

function Home() {
  return (
    <>
      <section className="container hero" aria-labelledby="hero-title">
        <div className="hero-copy">
          <p className="badge">{m.hero_status()}</p>
          <h1 id="hero-title">{m.hero_title()}</h1>
          <p className="lead">{m.hero_lead()}</p>
          <div className="actions">
            <a className="button button-primary" href="#tour">
              {m.hero_cta()}
              <Icon name="arrow" size={18} />
            </a>
            <a className="button button-secondary" href={repositoryUrl}>
              {m.cta_link()}
            </a>
          </div>
          <dl className="facts">
            {facts.map((fact) => (
              <div key={fact.id} className={`fact fact-${fact.id}`}>
                <dt>{fact.label()}</dt>
                <dd>{fact.value()}</dd>
              </div>
            ))}
          </dl>
        </div>
        <figure className="hero-media">
          <picture>
            <source type="image/webp" srcSet={`${hero1x} 1x, ${hero2x} 2x`} />
            <img src={heroImage} alt={m.hero_image_alt()} width={512} height={288} fetchPriority="high" />
          </picture>
          <dl className="card example" aria-label={m.example_label()}>
            {example.map((item) => (
              <div key={item.id} className={`stat stat-${item.id}`}>
                <dt>{item.label()}</dt>
                <dd>{item.value()}</dd>
              </div>
            ))}
          </dl>
        </figure>
      </section>

      <section id="tour" className="band" aria-labelledby="tour-title">
        <div className="container">
          <div className="section-head">
            <h2 id="tour-title">{m.tour_title()}</h2>
            <p>{m.tour_lead()}</p>
          </div>
          <ul className="tour">
            {imageCards.map((card) => (
              <li key={card.id} className={`card tour-card tour-${card.id}`}>
                <picture>
                  <source type="image/webp" srcSet={card.srcSet} />
                  <img src={card.image} alt={card.alt()} width={512} height={384} loading="lazy" decoding="async" />
                </picture>
                <div className="tour-body">
                  <TourCardTitle title={card.title()} icon={card.icon} />
                  <p>{card.body()}</p>
                </div>
              </li>
            ))}
            <li className="card tour-card tour-nutrition">
              <div className="tour-body">
                <TourCardTitle title={m.tour_nutrition_title()} icon="restaurant" />
                <p>{m.tour_nutrition_body()}</p>
              </div>
              <div className="tour-example">
                <p className="macro-head">
                  <span>{m.macro_example_label()}</span>
                  <strong>{m.macro_example_total()}</strong>
                </p>
                <div className="progress" aria-hidden="true">
                  <span style={{ width: '87%' }} />
                </div>
                <p className="macro-split">
                  <span>{m.macro_carbs()}</span>
                  <span>{m.macro_protein()}</span>
                  <span>{m.macro_fat()}</span>
                </p>
              </div>
            </li>
            <li className="card tour-card tour-coach">
              <div className="tour-body">
                <TourCardTitle title={m.tour_coach_title()} icon="sparkle" />
                <p>{m.tour_coach_body()}</p>
              </div>
              <div className="tour-example">
                <p className="coach-label">{m.coach_example_label()}</p>
                <p className="coach-hint">{m.coach_example_body()}</p>
              </div>
            </li>
          </ul>
        </div>
      </section>

      <section id="platforms" className="container section platforms" aria-labelledby="platforms-title">
        <div className="platforms-copy">
          <h2 id="platforms-title">{m.platforms_title()}</h2>
          <p>{m.platforms_lead()}</p>
        </div>
        <ul className="platform-tiles">
          {platforms.map((platform) => (
            <li key={platform.id} className="card platform">
              <Icon name={platform.icon} size={24} />
              <div>
                <h3>{platform.title()}</h3>
                <p>{platform.body()}</p>
              </div>
              <p className="platform-os">{platform.os()}</p>
            </li>
          ))}
        </ul>
      </section>

      <section id="faq" className="band faq-band" aria-labelledby="faq-title">
        <div className="container faq">
          <h2 id="faq-title">{m.faq_title()}</h2>
          <div className="faq-list">
            {faqs.map((faq, index) => (
              <details key={faq.id} className="card faq-item" open={index === 0}>
                <summary>{faq.question()}</summary>
                <p>{faq.answer()}</p>
              </details>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
