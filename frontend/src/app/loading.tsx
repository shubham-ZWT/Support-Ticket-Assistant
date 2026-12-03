import { RouteLoading } from '@/components/PageGate';

/** Shown while the next page's code loads. The page gate draws the spinner; this just keeps it from revealing too early. */
export default function Loading() {
  return <RouteLoading />;
}
