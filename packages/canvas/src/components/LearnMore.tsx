import { useContext } from 'react';
import type { GuideTopic } from '../view/guide.js';
import { GuideContext } from './context.js';

/** Opens the user guide at `topic`. Shows nothing when the host has no way to open the guide. */
export function LearnMore({ topic, about }: { topic: GuideTopic | undefined; about: string }) {
  const openGuide = useContext(GuideContext);
  if (!openGuide || !topic) return null;
  return (
    <button type="button" className="stc-link" aria-label={`Learn more about ${about}`} onClick={() => openGuide(topic)}>
      Learn more
    </button>
  );
}
