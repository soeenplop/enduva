import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { m } from '../paraglide/messages.js';
import { fetchActivitySharePreview } from '../shares/activity-share.functions';
import { RedactedRouteMap } from '../shares/RedactedRouteMap';
import type { ActivityRow } from './model';
import { mapConfigQuery } from './queries';
import { takeThumbnailSlot } from './thumbnail-budget';
import { SportIcon } from './ui';

type Props = Readonly<{ userId: string; activity: ActivityRow }>;

/** Keep map workers and route requests limited to rows actually in the viewport. */
export function RouteThumbnail({ userId, activity }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || activity.sport === 'swim_pool' || typeof IntersectionObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout>;
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timer);
      if (entry?.isIntersecting) timer = setTimeout(() => setVisible(true), 150);
      else setVisible(false);
    });
    observer.observe(node);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [activity.sport]);
  return (
    <div ref={ref} className="fjord-thumb">
      {visible ? <Preview userId={userId} activity={activity} /> : <Fallback activity={activity} />}
    </div>
  );
}

function Fallback({ activity }: Pick<Props, 'activity'>) {
  const { sport } = activity;
  if (sport !== 'ride' && sport !== 'run' && sport !== 'hike') return <SportIcon sport={sport} />;
  return (
    <img
      alt=""
      loading="lazy"
      className="size-full object-cover"
      src={sport === 'ride' ? '/fjord/pillar-endurance.webp' : '/fjord/hero-trail-run.webp'}
    />
  );
}

function Preview({ userId, activity }: Props) {
  // A read-only preview does not create a share. Never fall back to the unredacted detail.
  const route = useQuery({
    queryKey: ['activities', userId, 'route-thumbnail', activity.id],
    queryFn: () => {
      if (!takeThumbnailSlot()) return null;
      return fetchActivitySharePreview({
        data: { userId, activityId: activity.id, options: { includeRoute: true, includeHeartRate: false } },
      });
    },
    gcTime: 0,
    retry: false,
  });
  const segments = route.data?.ok && !route.isFetching && !route.isError ? route.data.preview.segmentPolylines : [];
  const config = useQuery({ ...mapConfigQuery, enabled: segments.length > 0, retry: false });
  if (!segments.length || !config.data) return <Fallback activity={activity} />;
  return (
    <RedactedRouteMap
      compact
      segmentPolylines={segments}
      styleUrl={config.data.styleUrl}
      ariaLabel={m.activity_map_aria()}
      heightClass="h-full"
      testId="activity-route-thumbnail"
    />
  );
}
