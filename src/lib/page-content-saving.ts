// Client-side, outlives the editors: a Page left before its Contenu was saved reopens from it
import type { PageContent } from './pages';
import { createSaveScheduler, type SaveScheduler } from './save-scheduler';

const SAVE_DELAY_MS = 1000;

const kept = new Map<string, SaveScheduler<PageContent>>();

/**
 * The save life of the Contenu of a Page, for the editor opening it. A Page left before its save
 * ended goes on with the same scheduler, so its later changes are saved after that save, and its
 * `content` is the one typed rather than the server's `initialContent`.
 */
export function openPageContent(
    pageId: string,
    save: (content: PageContent) => Promise<unknown>,
    initialContent: PageContent,
) {
    const scheduler = kept.get(pageId) ?? newScheduler(save);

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
            if (kept.get(pageId) === scheduler) return;
            if (!scheduler.hasUnsaved()) return;

            kept.set(pageId, scheduler);
            const unsubscribe = scheduler.subscribe(() => {
                if (scheduler.hasUnsaved()) return;
                unsubscribe();
                kept.delete(pageId);
            });
        },
    };
}

function newScheduler(save: (content: PageContent) => Promise<unknown>) {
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
