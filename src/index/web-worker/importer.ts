/** Controls and creates Dataview file importers, allowing for asynchronous loading and parsing of files. */

import { Component, MetadataCache, TFile, Vault } from "obsidian";
import CrossLinksPlugin from 'main';
import { Transferable } from "./transferable";
import ImportWorker from "index/web-worker/importer.worker";
import { ImportCommand } from "./message";

/** Settings for throttling import. */
export interface ImportThrottle {
    /** The number of workers to use for imports. */
    workers: number;
    /** A number between 0.1 and 1 which indicates total cpu utilization target; 0.1 means spend 10% of time  */
    utilization: number;
}

/** Default throttle configuration. */
export const DEFAULT_THROTTLE: ImportThrottle = {
    workers: 2,
    utilization: 0.75,
};

const JOB_TIMEOUT_MS = 30_000;

type QueueEntry = {
    file: TFile;
    requestPath: string;
    generation: number;
    resolve: (success: any) => void;
    reject: (failure: any) => void;
};

type OutstandingEntry = {
    promise: Promise<any>;
    resolve: (success: any) => void;
    reject: (failure: any) => void;
    dirty: boolean;
    generation: number;
};

/** Multi-threaded file parser which debounces rapid file requests automatically. */
export class MathImporter extends Component {
    /* Background workers which do the actual file parsing. */
    workers: Map<number, PoolWorker>;
    /** The next worker ID to hand out. */
    nextWorkerId: number;
    /** Is the importer active? */
    shutdown: boolean;
    /** Pending schedule timers (throttle delays). */
    private scheduleTimers: Set<number> = new Set();
    /** Per-path generation — bumped on rename/delete/re-import. */
    private generations: Map<string, number> = new Map();

    /** List of files which have been queued for a reload. */
    queue: QueueEntry[];
    /** Outstanding loads indexed by request path (stable at queue time). */
    outstanding: Map<string, OutstandingEntry>;
    /** Throttle settings. */
    throttle: () => ImportThrottle;

    public constructor(public plugin: CrossLinksPlugin, public vault: Vault, public metadataCache: MetadataCache, throttle?: () => ImportThrottle) {
        super();
        this.workers = new Map();
        this.shutdown = false;
        this.nextWorkerId = 0;
        this.throttle = throttle ?? (() => DEFAULT_THROTTLE);

        this.queue = [];
        this.outstanding = new Map();
    }

    private nextGeneration(path: string): number {
        const gen = (this.generations.get(path) ?? 0) + 1;
        this.generations.set(path, gen);
        return gen;
    }

    /** Invalidate in-flight/queued work for a path (rename/delete). */
    public invalidate(path: string): void {
        this.nextGeneration(path);

        const outstanding = this.outstanding.get(path);
        if (outstanding) {
            outstanding.dirty = false;
            outstanding.reject(new Error(`Import invalidated: ${path}`));
            this.outstanding.delete(path);
        }

        this.queue = this.queue.filter((entry) => {
            if (entry.requestPath === path) {
                entry.reject(new Error(`Import invalidated: ${path}`));
                return false;
            }
            return true;
        });

        for (const worker of this.workers.values()) {
            if (worker.active?.requestPath === path) {
                // Let the job finish naturally; result will be dropped via generation check
                worker.active.stale = true;
            }
        }
    }

    /**
     * Queue the given file for importing. Multiple import requests for the same file in a short time period will be de-bounced
     * and all be resolved by a single actual file reload — but if the file changes again while in-flight, it is re-queued.
     */
    public import<T>(file: TFile): Promise<T> {
        if (this.shutdown) {
            return Promise.reject(new Error("Importer terminated"));
        }

        const requestPath = file.path;
        const existing = this.outstanding.get(requestPath);
        if (existing) {
            // File changed again while a parse is in-flight — re-run after current finishes
            existing.dirty = true;
            return existing.promise;
        }

        let resolve!: (success: any) => void;
        let reject!: (failure: any) => void;
        const promise: Promise<T> = new Promise((res, rej) => {
            resolve = res;
            reject = rej;
        });

        const generation = this.nextGeneration(requestPath);
        this.outstanding.set(requestPath, { promise, resolve, reject, dirty: false, generation });
        this.queue.push({ file, requestPath, generation, resolve, reject });
        this.schedule();
        return promise;
    }

    /** Reset any active throttles on the importer (such as if the utilization changes). */
    public unthrottle() {
        for (let worker of this.workers.values()) {
            worker.availableAt = Date.now();
        }
    }

    /** Poll from the queue and execute if there is an available worker. */
    private schedule() {
        if (this.queue.length == 0 || this.shutdown) return;

        const worker = this.availableWorker();
        if (!worker) return;

        const entry = this.queue.shift()!;
        const { file, requestPath, generation, resolve, reject } = entry;

        // Drop stale queue entries (superseded by a newer generation)
        if ((this.generations.get(requestPath) ?? 0) !== generation) {
            reject(new Error(`Import superseded: ${requestPath}`));
            this.schedule();
            return;
        }

        worker.active = {
            file,
            requestPath,
            generation,
            resolve,
            reject,
            startedAt: Date.now(),
            stale: false,
        };

        worker.timeoutId = window.setTimeout(() => {
            if (!worker.active || worker.active.requestPath !== requestPath) return;
            console.error(`Cross-Links: Import timed out for ${requestPath}`);
            this.finish(worker, { $error: `Import timed out after ${JOB_TIMEOUT_MS}ms` }, true);
        }, JOB_TIMEOUT_MS);
        this.scheduleTimers.add(worker.timeoutId);

        this.vault.cachedRead(file)
            .then((c) => {
                if (!worker.active || worker.active.requestPath !== requestPath) return;
                try {
                    const metadata = this.metadataCache.getFileCache(file);
                    if (!metadata) {
                        // Cache not ready yet — re-queue shortly instead of failing hard
                        this.clearWorkerTimeout(worker);
                        const outstanding = this.outstanding.get(requestPath);
                        this.outstanding.delete(requestPath);
                        worker.active = undefined;
                        const timer = window.setTimeout(() => {
                            this.scheduleTimers.delete(timer);
                            if (!this.shutdown) void this.import(file).then(resolve, reject);
                            else reject(new Error("Importer terminated"));
                            // Re-attach waiters if we wiped outstanding
                            if (outstanding && this.outstanding.has(requestPath)) {
                                // new outstanding already created by import()
                            }
                            this.schedule();
                        }, 50);
                        this.scheduleTimers.add(timer);
                        return;
                    }
                    worker.worker.postMessage(
                        Transferable.transferable({
                            type: "markdown",
                            path: requestPath,
                            contents: c,
                            metadata,
                            excludeExampleCallout: this.plugin.extraSettings.excludeExampleCallout,
                        } as ImportCommand)
                    );
                } catch (error) {
                    console.error(`Cross-Links: Failed to post message to worker for ${requestPath}:`, error);
                    this.finish(worker, { $error: `Failed to send to worker: ${error}` });
                }
            })
            .catch((error) => {
                console.error(`Cross-Links: Failed to read file ${requestPath}:`, error);
                this.finish(worker, { $error: `Failed to read file: ${error}` });
            });
    }

    private clearWorkerTimeout(worker: PoolWorker) {
        if (worker.timeoutId !== undefined) {
            window.clearTimeout(worker.timeoutId);
            this.scheduleTimers.delete(worker.timeoutId);
            worker.timeoutId = undefined;
        }
    }

    /** Finish the parsing of a file, potentially queueing a new file. */
    private finish(worker: PoolWorker, data: any, killWorker = false) {
        if (!worker.active) {
            console.error("Cross-Links: Worker finished but no active task found");
            return;
        }

        this.clearWorkerTimeout(worker);

        const { file, requestPath, generation, resolve, reject, stale } = worker.active;
        const outstanding = this.outstanding.get(requestPath);
        const currentGen = this.generations.get(requestPath) ?? 0;
        const isStale = stale || generation !== currentGen;
        const shouldReimport = !isStale && !("$error" in data) && outstanding?.dirty === true;

        // Recycle / kill the worker slot first so a dirty re-import can schedule immediately
        if (killWorker) {
            worker.active = undefined;
            this.workers.delete(worker.id);
            try {
                worker.worker.terminate();
            } catch {
                // already dead
            }
        } else if (this.workers.size > this.throttle().workers) {
            worker.active = undefined;
            this.workers.delete(worker.id);
            terminate(worker);
        } else {
            const now = Date.now();
            const start = worker.active.startedAt;
            const utilization = Math.max(0.1, Math.min(1.0, this.throttle().utilization));
            const delay = (now - start) * (1 / utilization - 1);

            worker.active = undefined;

            if (delay > 1e-10 && !shouldReimport) {
                worker.availableAt = now + delay;
                const timer = window.setTimeout(() => {
                    this.scheduleTimers.delete(timer);
                    this.schedule();
                }, delay);
                this.scheduleTimers.add(timer);
            } else {
                worker.availableAt = now;
            }
        }

        if (shouldReimport && !this.shutdown) {
            // File changed during the parse — don't settle waiters with stale data;
            // re-read and fulfill the same resolve/reject.
            this.outstanding.delete(requestPath);
            void this.import(file).then(resolve, reject);
            this.schedule();
            return;
        }

        try {
            if (isStale) {
                reject(new Error(`Import stale: ${requestPath}`));
            } else if ("$error" in data) {
                console.error(`Cross-Links: Failed to import ${requestPath}:`, data["$error"]);
                reject(data["$error"]);
            } else {
                // Tag result with the path we requested so reload can validate
                if (data && typeof data === "object" && data.result && !data.result.$path) {
                    data.result.$path = requestPath;
                }
                resolve(data);
            }
        } catch (error) {
            console.error(`Cross-Links: Error resolving worker result for ${requestPath}:`, error);
            reject(error);
        }

        this.outstanding.delete(requestPath);
        this.schedule();
    }

    /** Obtain an available worker, returning undefined if one does not exist. */
    private availableWorker(): PoolWorker | undefined {
        const now = Date.now();
        for (let worker of this.workers.values()) {
            if (!worker.active && worker.availableAt <= now) {
                return worker;
            }
        }

        // Make a new worker if we can.
        if (this.workers.size < this.throttle().workers) {
            let worker = this.newWorker();
            this.workers.set(worker.id, worker);
            return worker;
        }

        return undefined;
    }

    /** Create a new worker bound to this importer. */
    private newWorker(): PoolWorker {
        let worker: PoolWorker = {
            id: this.nextWorkerId++,
            availableAt: Date.now(),
            worker: new ImportWorker(),
        };

        worker.worker.onmessage = (evt) => {
            try {
                this.finish(worker, Transferable.value(evt.data));
            } catch (error) {
                console.error("Cross-Links: Error handling worker message:", error);
                if (worker.active) {
                    this.finish(worker, { $error: `Worker message error: ${error}` });
                }
            }
        };

        worker.worker.onerror = (evt) => {
            console.error("Cross-Links: Worker error:", evt.message, evt.error);
            if (worker.active) {
                this.finish(worker, { $error: `Worker error: ${evt.message}` }, true);
            } else {
                this.workers.delete(worker.id);
                try {
                    worker.worker.terminate();
                } catch {
                    // already dead
                }
                this.schedule();
            }
        };

        return worker;
    }

    /** Reject all outstanding promises and close all workers on close. */
    public onunload(): void {
        this.shutdown = true;

        for (const timer of this.scheduleTimers) {
            window.clearTimeout(timer);
        }
        this.scheduleTimers.clear();
        
        // Terminate all workers and clean up their resources
        for (let worker of this.workers.values()) {
            this.clearWorkerTimeout(worker);
            terminate(worker);
        }
        this.workers.clear();

        // Reject all queued promises
        for (const entry of this.queue) {
            entry.reject("Importer terminated");
        }
        this.queue = [];

        // Clear outstanding promises
        for (const entry of this.outstanding.values()) {
            entry.reject(new Error("Importer terminated"));
        }
        this.outstanding.clear();
        this.generations.clear();
    }
}

/** A worker in the pool of executing workers. */
interface PoolWorker {
    /** The id of this worker. */
    id: number;
    /** The raw underlying worker. */
    worker: Worker;
    /** UNIX time indicating the next time this worker is available for execution according to target utilization. */
    availableAt: number;
    /** The active promise this worker is working on, if any. */
    active?: {
        file: TFile;
        requestPath: string;
        generation: number;
        resolve: (success: any) => void;
        reject: (failure: any) => void;
        startedAt: number;
        stale: boolean;
    };
    /** Watchdog timeout for hung jobs. */
    timeoutId?: number;
}

/** Terminate a pool worker. */
function terminate(worker: PoolWorker) {
    worker.worker.terminate();

    if (worker.active) worker.active.reject("Terminated");
    worker.active = undefined;
}
