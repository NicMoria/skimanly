'use client';

import { Download, ExternalLink, Share } from 'lucide-react';
import { useMemo, useState } from 'react';
import { canShareFile, shareFile } from '@/lib/share-file';
import Modal from './Modal';

const GARMIN_HELP = 'https://support.garmin.com/en-US/?faq=wKuZXCaZRP4mWPX5aRz5h5';

/**
 * Send a route to a Garmin watch. Garmin lets only business partners send courses directly, so this uses the way
 * Garmin documents for everyone: open the GPX file in the Garmin Connect app, which sends it to the watch.
 */
export default function WatchSheet({
  file,
  onClose,
  onDownload,
}: {
  /** The route as a GPX file; the sheet is open while there is one. */
  file: File | null;
  onClose: () => void;
  onDownload: () => void;
}) {
  const [failedFile, setFailedFile] = useState<File | null>(null);
  const canShare = useMemo(() => !!file && file !== failedFile && canShareFile(file, navigator), [file, failedFile]);

  const send = async () => {
    if (!file || !canShare) return onDownload();
    const res = await shareFile(file, navigator);
    if (res === 'failed') setFailedFile(file); // the steps and the button switch to the download
  };

  return (
    <Modal
      open={!!file}
      onClose={onClose}
      title="Send to your Garmin"
      footer={
        <button
          type="button"
          onClick={send}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-slate-900 text-[16px] font-semibold text-white hover:bg-slate-800"
        >
          {canShare ? <Share size={18} aria-hidden /> : <Download size={18} aria-hidden />}
          {canShare ? 'Share the route' : 'Download the route'}
        </button>
      }
    >
      <WatchSteps canShare={canShare} />
    </Modal>
  );
}

export function WatchSteps({ canShare }: { canShare: boolean }) {
  const steps = [
    canShare ? (
      <>
        Tap <b>Share the route</b> and pick <b>Garmin Connect</b> (or “Copy to Connect”).
      </>
    ) : (
      <>
        <b>Download the route</b>, open the file and pick <b>Garmin Connect</b>. On a computer, import it on the Garmin
        Connect website under Courses.
      </>
    ),
    <>Choose a course type and save.</>,
    <>
      In the course, tap <b>Send to Device</b> and pick your watch.
    </>,
  ];
  return (
    <div className="space-y-4 pt-1 text-[15px] leading-relaxed text-slate-700">
      <ol className="space-y-3">
        {steps.map((s, i) => (
          <li key={i} className="flex gap-3">
            <span className="tabular inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-900/[0.06] text-[13px] font-semibold text-slate-900">
              {i + 1}
            </span>
            <span>{s}</span>
          </li>
        ))}
      </ol>
      <p className="rounded-2xl bg-slate-900/[0.04] px-4 py-3 text-[14px] text-slate-600">
        The line is only accurate to about 10–20 m and doesn’t know today’s snow. Choose your own track on site.
      </p>
      <a
        href={GARMIN_HELP}
        target="_blank"
        rel="noreferrer"
        className="inline-flex h-11 items-center gap-1 text-[14px] font-medium text-sky-700"
      >
        Garmin’s own help <ExternalLink size={14} aria-hidden />
      </a>
    </div>
  );
}
