import type { CustomFood } from '@enduva/api-client';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { secondaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { CustomFoodForm } from '../nutrition/CustomFoodForm';
import { removeCustomFood } from '../nutrition/diary.functions';
import { writeErrorText } from '../nutrition/DiaryUi';
import { customFoodsQuery, loaded } from '../nutrition/queries';
import { type Status, useWrite } from '../nutrition/write';
import { m } from '../paraglide/messages.js';
import { dangerButton } from '../strength/ui';

export const Route = createFileRoute('/nutrition/custom-foods/$foodId')({
  head: () => ({ meta: [{ title: `${m.custom_food_edit()} · ${m.meta_title()}` }] }),
  component: CustomFoodPage,
});

function CustomFoodPage() {
  const { userId } = Route.useRouteContext();
  const { foodId } = Route.useParams();
  const query = useQuery(customFoodsQuery(userId));
  useAccountGuard([query.data], `/nutrition/custom-foods/${foodId}`);
  const list = loaded(query.data);
  const food = list?.items.find((f) => f.id === foodId);
  let body;
  if (query.isError) body = <LoadError message={m.diary_error()} onRetry={() => void query.refetch()} />;
  else if (list === undefined) body = <p className="text-muted">{m.foods_loading()}</p>;
  else if (food === undefined) body = <p className={`${box} p-4 text-muted`}>{m.food_not_found()}</p>;
  else
    body = (
      <>
        {/* No key on the version: a conflict's refetch keeps the draft and its notice. */}
        <CustomFoodForm userId={userId} food={food} />
        <DeleteCustomFood userId={userId} food={food} />
      </>
    );
  return (
    <>
      <PageHeader
        id="custom-food-title"
        title={food?.name ?? m.custom_food_edit()}
        actions={
          <Link to="/nutrition/custom-foods" className={`${secondaryButton} min-h-11 gap-2`}>
            <Icon name="arrowBack" size={18} />
            {m.custom_foods_back()}
          </Link>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">{body}</div>
    </>
  );
}

/** Deleting asks first; diary entries already logged keep their snapshot. */
function DeleteCustomFood({ userId, food }: Readonly<{ userId: string; food: CustomFood }>) {
  const write = useWrite(['diary', userId], `/nutrition/custom-foods/${food.id}`);
  const navigate = useNavigate();
  const [step, setStep] = useState<Status | 'confirm'>('idle');
  async function confirm() {
    setStep('pending');
    const result = await write(removeCustomFood({ data: { userId, id: food.id, version: food.version } }));
    if (result.ok || result.error === 'not_found') return void navigate({ to: '/nutrition/custom-foods' });
    setStep({ error: writeErrorText(result.error) });
  }
  return (
    <section
      aria-label={m.custom_food_delete()}
      className={`${box} flex flex-wrap items-center gap-3 border-danger p-4`}
    >
      <h2 className="flex-1 text-lead text-danger">{m.custom_food_delete()}</h2>
      {step === 'idle' ? (
        <button type="button" className={dangerButton} onClick={() => setStep('confirm')}>
          {m.strength_delete()}
        </button>
      ) : (
        <>
          <p className="w-full text-small text-muted">{m.custom_food_delete_text()}</p>
          {typeof step === 'object' && (
            <p role="alert" className="w-full text-danger">
              {step.error}
            </p>
          )}
          <button type="button" className={dangerButton} disabled={step === 'pending'} onClick={() => void confirm()}>
            {m.strength_delete_confirm()}
          </button>
          <button type="button" className={secondaryButton} onClick={() => setStep('idle')}>
            {m.strength_cancel()}
          </button>
        </>
      )}
    </section>
  );
}
