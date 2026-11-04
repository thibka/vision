// Client-side, outlives the editors: a Page left before its Contenu was saved reopens from it
import type { PageContent } from './pages';

const SAVE_DELAY_MS = 1000;

type SavePageContent = (content: PageContent) => Promise<unknown>;

const unsavedPages = new Map<string, SaveScheduler<PageContent>>();

/**
 * The save life of the Contenu of a Page, for the editor opening it. A Page left before its save
 * ended goes on with the same scheduler, so its later changes are saved after that save, and its
 * `content` is the one typed rather than the server's `initialContent`.
 */
export function openPageContent(
    pageId: string,
    save: SavePageContent,
    initialContent: PageContent,
) {
    const scheduler = unsavedPages.get(pageId) ?? newScheduler(save);

    return {
        /** The Contenu to show: the latest typed if the Page was kept, else the initial one */
        content: scheduler.latest() ?? initialContent,

        /** Signals a change, with the Contenu as it now stands */
        change: scheduler.change,

        /** True once a save has failed, until a later save succeeds */
        hasFailed: scheduler.hasFailed,

        /** Calls `listener` whenever `hasFailed` may have changed. Returns the unsubscribe. */
        subscribe: scheduler.subscribe,

        /**
         * For the editor leaving the Page: saves what is pending at once, without the navigation
         * waiting for it, and keeps the Page until everything is saved. A Page whose last save
         * failed is kept too, so it reopens from the Contenu typed.
         */
        leave() {
            scheduler.saveNow();
            // Already kept when the Page reopened, and still watched until everything is saved
            if (unsavedPages.get(pageId) === scheduler) return;
            if (!scheduler.hasUnsaved()) return;

            unsavedPages.set(pageId, scheduler);
            const unsubscribe = scheduler.subscribe(() => {
                if (scheduler.hasUnsaved()) return;
                unsubscribe();
                unsavedPages.delete(pageId);
            });
        },
    };
}

function newScheduler(save: SavePageContent) {
    const scheduler = createSaveScheduler(save, SAVE_DELAY_MS);
    saveOnUnload(scheduler);
    return scheduler;
}

/**
 * While something is unsaved, whether the Page is open or was left, and after a failed save until a
 * later one succeeds, closing or reloading the tab saves what is pending at once and has the
 * browser warn: it may cut the save short. Listening only then keeps the tab closing normally, and
 * in the back/forward cache, once all is saved.
 */
function saveOnUnload(scheduler: SaveScheduler<PageContent>) {
    function onBeforeUnload(event: BeforeUnloadEvent) {
        scheduler.saveNow();
        if (scheduler.hasUnsaved()) event.preventDefault();
    }
    scheduler.subscribe(() => {
        if (scheduler.hasUnsaved()) {
            window.addEventListener('beforeunload', onBeforeUnload);
        } else {
            window.removeEventListener('beforeunload', onBeforeUnload);
        }
    });
}

// The scheduler is free of React and BlockNote, like the module around it
type SaveScheduler<T> = ReturnType<typeof createSaveScheduler<T>>;

/**
 * Schedules the saves of a Contenu while it is being edited. A save starts `delay` ms after the
 * last change, and only one runs at a time: a save can never overwrite a more recent one.
 */
function createSaveScheduler<T>(
    save: (content: T) => Promise<unknown>,
    delay: number,
) {
    let latest: T | undefined;
    // Set while the delay since the last change is running
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The delay has passed since the last change, which waits for the running save to end
    let isDue = false;
    let isSaving = false;
    // The last save failed, and no save has succeeded since
    let lastSaveFailed = false;
    const listeners = new Set<() => void>();

    function notify() {
        for (const listener of listeners) listener();
    }

    async function saveIfDue() {
        if (!isDue || isSaving) return;
        isDue = false;
        isSaving = true;
        try {
            await save(latest as T);
            lastSaveFailed = false;
        } catch {
            // Not retried: the next change starts a new save
            lastSaveFailed = true;
        } finally {
            isSaving = false;
        }
        // The changes made during the save leave together, with the latest Contenu only
        saveIfDue();
        notify();
    }

    /** Saves the pending change without waiting for the delay, or once the running save ends */
    function saveNow() {
        if (timer === undefined) return;
        clearTimeout(timer);
        timer = undefined;
        isDue = true;
        saveIfDue();
    }

    return {
        /** Signals a change, with the Contenu as it now stands. Nothing is saved before one. */
        change(content: T) {
            latest = content;
            isDue = false;
            clearTimeout(timer);
            timer = setTimeout(saveNow, delay);
            notify();
        },

        saveNow,

        /** True while a change waits for its save, while a save is running, or after a failed one */
        hasUnsaved() {
            return timer !== undefined || isDue || isSaving || lastSaveFailed;
        },

        /** True once a save has failed, until a later save succeeds */
        hasFailed() {
            return lastSaveFailed;
        },

        /** The Contenu of the last change signaled, if any */
        latest() {
            return latest;
        },

        /**
         * Calls `listener` whenever what `hasUnsaved` or `hasFailed` say may have changed. Returns
         * the unsubscribe.
         */
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}
