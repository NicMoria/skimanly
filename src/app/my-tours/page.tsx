import type { Metadata } from 'next';
import MyTours from '@/components/MyTours';

export const metadata: Metadata = {
  title: 'My tours — Shredtopia',
  robots: { index: false, follow: false },
};

export default function Page() {
  return <MyTours />;
}
