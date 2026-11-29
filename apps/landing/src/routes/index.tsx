import { createFileRoute } from '@tanstack/react-router';
import { repositoryUrl } from '../../site.mjs';
import heroImage from '../assets/hero-trail-run.jpg';
import enduranceImage from '../assets/pillar-endurance.jpg';
import strengthImage from '../assets/pillar-strength.jpg';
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
  { id: 'food', value: m.hero_fact_food_value, label: m.hero_fact_food_label },
] as const;

const example = [
  { id: 'run', label: m.example_run_label, value: m.example_run_value },
  { id: 'strength', label: m.example_strength_label, value: m.example_strength_value },
  { id: 'carbs', label: m.example_carbs_label, value: m.example_carbs_value },
] as const;

const imagePillars = [
  {
    id: 'endurance',
    icon: 'bike',
    image: enduranceImage,
    alt: m.pillar_endurance_image_alt,
    title: m.pillar_endurance_title,
    body: m.pillar_endurance_body,
  },
  {
    id: 'strength',
    icon: 'strength',
    image: strengthImage,
    alt: m.pillar_strength_image_alt,
    title: m.pillar_strength_title,
    body: m.pillar_strength_body,
  },
] as const;

const platformPoints = [m.platforms_watch_point, m.platforms_iphone_point, m.platforms_web_point];

const platforms: readonly { id: string; icon: IconName; title: () => string; body: () => string; os: () => string }[] =
  [
    {
      id: 'watch',
      icon: 'watch',
      title: m.platform_watch_title,
      body: m.platform_watch_body,
      os: () => 'watchOS 27',
    },
    { id: 'iphone', icon: 'phone', title: m.platform_iphone_title, body: m.platform_iphone_body, os: () => 'iOS 27' },
    {
      id: 'web',
      icon: 'laptop',
      title: m.platform_web_title,
      body: m.platform_web_body,
      os: m.platform_web_requirement,
    },
  ];

function Home() {
  return (
    <>
      <section className="container hero" aria-labelledby="hero-title">
        <div className="hero-copy">
          <p className="badge">{m.hero_status()}</p>
          <h1 id="hero-title">{m.hero_title()}</h1>
          <p className="lead">{m.hero_lead()}</p>
          <div className="actions">
            <a className="button button-primary" href="#pillars">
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
          <img src={heroImage} alt={m.hero_image_alt()} width={512} height={286} fetchPriority="high" />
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

      <section id="pillars" className="band" aria-labelledby="pillars-title">
        <div className="container">
          <div className="section-head">
            <h2 id="pillars-title">{m.pillars_title()}</h2>
            <p>{m.pillars_lead()}</p>
          </div>
          <ul className="pillars">
            {imagePillars.map((pillar) => (
              <li key={pillar.id} className={`card pillar pillar-${pillar.id}`}>
                <img src={pillar.image} alt={pillar.alt()} width={512} height={382} loading="lazy" decoding="async" />
                <div className="pillar-body">
                  <div className="pillar-title">
                    <h3>{pillar.title()}</h3>
                    <Icon name={pillar.icon} />
                  </div>
                  <p>{pillar.body()}</p>
                </div>
              </li>
            ))}
            <li className="card pillar pillar-nutrition">
              <div className="pillar-body">
                <div className="pillar-title">
                  <h3>{m.pillar_nutrition_title()}</h3>
                  <Icon name="restaurant" />
                </div>
                <p>{m.pillar_nutrition_body()}</p>
              </div>
              <div className="macro-example">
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
          </ul>
        </div>
      </section>

      <section id="platforms" className="container section platforms" aria-labelledby="platforms-title">
        <div className="platforms-copy">
          <h2 id="platforms-title">{m.platforms_title()}</h2>
          <p>{m.platforms_lead()}</p>
          <ul className="checklist">
            {platformPoints.map((point) => (
              <li key={point()}>
                <Icon name="check" />
                <span>{point()}</span>
              </li>
            ))}
          </ul>
        </div>
        <ul className="platform-tiles">
          {platforms.map((platform) => (
            <li key={platform.id} className="card platform">
              <Icon name={platform.icon} size={28} />
              <div>
                <h3>{platform.title()}</h3>
                <p>{platform.body()}</p>
              </div>
              <p className="platform-os">{platform.os()}</p>
            </li>
          ))}
        </ul>
      </section>

      <section id="ai" className="container section section-ai" aria-labelledby="ai-title">
        <div className="card ai">
          <h2 id="ai-title">{m.ai_title()}</h2>
          <p>{m.ai_body()}</p>
        </div>
      </section>

      <section className="container section-cta" aria-labelledby="cta-title">
        <div className="cta">
          <div>
            <h2 id="cta-title">{m.cta_title()}</h2>
            <p>{m.cta_body()}</p>
          </div>
          <a className="button button-on-primary" href={repositoryUrl}>
            {m.cta_link()}
          </a>
        </div>
      </section>
    </>
  );
}
