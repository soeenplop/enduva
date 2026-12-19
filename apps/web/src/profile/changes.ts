import type { MeUpdate } from '@enduva/api-client';
import { formText } from '../components/form';
import type { Profile } from './functions';
import { formGoals } from './GoalsField';

/**
 * Only the fields the profile form changed; an emptied optional field becomes null (cleared). The height is health
 * data (#516): without the health-data consent it is never sent, whatever the form or a cached profile holds.
 */
export function profileChanges(form: FormData, me: Profile['me'], healthData: boolean): MeUpdate {
  const text = (name: string) => formText(form, name).trim();
  const optional = (name: string) => text(name) || null;
  const height = text('heightCm');
  const next = {
    displayName: optional('displayName'),
    birthDate: optional('birthDate'),
    sex: optional('sex') as MeUpdate['sex'],
    ...(healthData ? { heightCm: height === '' ? null : Number(height) } : {}),
    locale: text('locale') as MeUpdate['locale'],
    timeZone: text('timeZone'),
    // The training load model (#699): switching recomputes the history on the server.
    ...(form.has('loadModel') ? { loadModel: text('loadModel') as MeUpdate['loadModel'] } : {}),
  };
  const changed: MeUpdate = Object.fromEntries(
    Object.entries(next).filter(([key, value]) => me[key as keyof typeof next] !== value),
  );
  if (form.has('hrMaxFormula') && text('hrMaxFormula') !== (me.hrMaxFormula ?? 'nes'))
    changed.hrMaxFormula = text('hrMaxFormula') as NonNullable<MeUpdate['hrMaxFormula']>;
  if (form.has('foodCountry')) {
    const country = text('foodCountry');
    const retailers = text('retailers')
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean);
    if (country !== (me.foodSearch?.country ?? 'DACH') || retailers.join() !== (me.foodSearch?.retailers ?? []).join())
      changed.foodSearch = { country, retailers };
  }
  if (form.has('weekStart')) {
    const preferences: NonNullable<MeUpdate['preferences']> = {
      weekStart: Number(text('weekStart')),
      units: text('units') === 'imperial' ? 'imperial' : 'metric',
      waterMl: Number(text('waterMl')),
    };
    const previous = me.preferences;
    if (
      preferences.weekStart !== (previous?.weekStart ?? 1) ||
      preferences.units !== (previous?.units ?? 'metric') ||
      preferences.waterMl !== (previous?.waterMl ?? 0)
    )
      changed.preferences = preferences;
  }
  const goals = formGoals(form);
  return goals.join() === me.goals.join() ? changed : { ...changed, goals };
}
