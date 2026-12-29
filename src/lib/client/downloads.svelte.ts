import { saveBlob, type Progress } from './media';
import { explain } from './errors';

export type Job = {
  id: number;
  name: string;
  run: (signal: AbortSignal, progress: Progress) => Promise<Blob>;
  status: 'queued' | 'active' | 'done' | 'failed' | 'cancelled';
  progress: number;
  error?: string;
};

export class Downloads {
  #active = new Map<number, AbortController>();
  #notify: (message: string) => void;
  #uid = 0;
  jobs = $state<Job[]>([]);
  running = $derived(this.jobs.filter((entry) => ['queued', 'active'].includes(entry.status)).length);
  constructor(notify: (message: string) => void) {
    this.#notify = notify;
  }

  add(name: string, run: Job['run']) {
    this.jobs.unshift({ id: ++this.#uid, name, run, status: 'queued', progress: 0 });
    this.#notify('已加入下载队列');
    this.#next();
  }

  #next() {
    if (this.#active.size >= 2) return;
    const job = this.jobs.findLast((item) => item.status === 'queued');
    if (!job) return;
    const controller = new AbortController();
    this.#active.set(job.id, controller);
    job.status = 'active';
    job.progress = 0;
    Promise.resolve()
      .then(() => job.run(controller.signal, (progress) => (job.progress = progress)))
      .then((blob) => {
        controller.signal.throwIfAborted();
        saveBlob(blob, job.name);
        job.status = 'done';
        job.progress = 1;
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        job.status = 'failed';
        job.error = explain(error, '下载未完成');
        this.#notify(job.error);
      })
      .finally(() => {
        this.#active.delete(job.id);
        this.#next();
      });
  }
  cancel(job: Job) {
    job.status = 'cancelled';
    this.#active.get(job.id)?.abort();
  }
  retry(job: Job) {
    if (this.#active.has(job.id)) return;
    job.status = 'queued';
    job.error = '';
    this.#next();
  }
  clear() {
    this.jobs = this.jobs.filter((job) => ['queued', 'active'].includes(job.status));
  }
  destroy() {
    for (const job of this.jobs) if (job.status === 'active' || job.status === 'queued') this.cancel(job);
  }
}
