import type { DiaryMeal } from '@enduva/api-client';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { secondaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { formatDay, mealName, useToday } from '../nutrition/DiaryUi';
import { Recognition, StartForm } from '../nutrition/RecognitionFlow';
import { Review } from '../nutrition/RecognitionReview';
import { m } from '../paraglide/messages.js';
import { validateAddSearch } from './nutrition.add';

interface RecognizeSearch {
  readonly date?: string;
  readonly meal?: DiaryMeal;
  readonly id?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const Route = createFileRoute('/nutrition/recognize')({
  validateSearch: (search: Record<string, unknown>): RecognizeSearch => {
    const { date, meal } = validateAddSearch(search);
    const id = search['id'];
    return {
      ...(date !== undefined && { date }),
      ...(meal !== undefined && { meal }),
      ...(typeof id === 'string' && UUID.test(id) && { id }),
    };
  },
  head: () => ({ meta: [{ title: `${m.recognition_title()} · ${m.meta_title()}` }] }),
  component: RecognizePage,
});

/**
 * AI meal recognition (task 3.8c): a description and/or a photo goes to the API, the worker recognises the items
 * (the page polls), the user answers the clarifying questions or skips them, reviews the items and confirms; only
 * then are diary entries written. The recognition's id is in the URL, so a reload resumes it.
 */
function RecognizePage() {
  const { userId } = Route.useRouteContext();
  const search = Route.useSearch();
  const today = useToday();
  const navigate = useNavigate();
  const date = search.date ?? today;
  const meal = search.meal ?? 'snack';
  if (date === null) return <p className="text-muted">{m.foods_loading()}</p>;
  const target = { date, meal };
  const restart = () => void navigate({ to: '/nutrition/recognize', search: target });
  return (
    <>
      <PageHeader
        id="recognize-title"
        title={m.recognition_title()}
        subtitle={`${mealName[meal]()} · ${formatDay(date)}`}
        actions={
          <Link to="/nutrition/add" search={target} className={`${secondaryButton} min-h-11 gap-2`}>
            <Icon name="arrowBack" size={18} />
            {m.diary_back_to_add()}
          </Link>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {search.id === undefined ? (
          <StartForm
            userId={userId}
            onStarted={(id) => void navigate({ to: '/nutrition/recognize', search: { ...search, id }, replace: true })}
          />
        ) : (
          <Recognition
            key={search.id}
            userId={userId}
            id={search.id}
            onRestart={restart}
            review={(recognition) => (
              <Review
                key={`${recognition.id}:${String(recognition.refined)}`}
                userId={userId}
                recognition={recognition}
                target={target}
              />
            )}
          />
        )}
      </div>
    </>
  );
}
