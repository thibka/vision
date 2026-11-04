import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPageContent } from './page-content-saving';
import type { PageContent } from './pages';

const DELAY = 1000;

type Save = {
    content: PageContent;
    isRunning: boolean;
    resolve: () => void;
    reject: () => void;
};

let saves: Save[];
let running: number;
let maxRunning: number;
let listeners: Set<(event: BeforeUnloadEvent) => void>;
let pageCount = 0;

// A save that ends only when the test resolves or rejects it
function fakeSave(content: PageContent) {
    running++;
    maxRunning = Math.max(maxRunning, running);
    return new Promise<void>((resolve, reject) => {
        const save: Save = {
            content,
            isRunning: true,
            resolve: () => {
                save.isRunning = false;
                running--;
                resolve();
            },
            reject: () => {
                save.isRunning = false;
                running--;
                reject(new Error('Save failed'));
            },
        };
        saves.push(save);
    });
}

// Each test gets its own Page, as the module keeps Pages across the tests
function openPage(initial = text('server'), pageId = `page-${pageCount}`) {
    return openPageContent(pageId, fakeSave, initial);
}

function text(value: string): PageContent {
    return [{ id: value, type: 'paragraph', content: value }] as PageContent;
}

function wait(ms: number) {
    return vi.advanceTimersByTimeAsync(ms);
}

const contents = () => saves.map((save) => save.content);

// What the browser does when the tab closes: calls the listeners, and tells if it would warn
function closeTab() {
    const event = { preventDefault: vi.fn() } as unknown as BeforeUnloadEvent;
    for (const listener of [...listeners]) listener(event);
    return { warns: vi.mocked(event.preventDefault).mock.calls.length > 0 };
}

beforeEach(() => {
    pageCount++;
    vi.useFakeTimers();
    saves = [];
    running = 0;
    maxRunning = 0;
    listeners = new Set();
    vi.stubGlobal('window', {
        addEventListener: (_: string, listener: never) =>
            listeners.add(listener),
        removeEventListener: (_: string, listener: never) =>
            listeners.delete(listener),
    });
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('save', () => {
    it('saves the Contenu once the delay has passed', async () => {
        const page = openPage();

        page.change(text('a'));
        await wait(DELAY - 1);
        expect(saves).toEqual([]);
        await wait(1);

        expect(contents()).toEqual([text('a')]);
    });

    it('runs one save at a time, and saves the changes made during it together after it', async () => {
        const page = openPage();

        page.change(text('a'));
        await wait(DELAY);
        page.change(text('ab'));
        await wait(DELAY / 2);
        page.change(text('abc'));
        await wait(DELAY * 2);
        expect(contents()).toEqual([text('a')]);

        saves[0].resolve();
        await wait(0);
        expect(contents()).toEqual([text('a'), text('abc')]);
        expect(maxRunning).toBe(1);
    });
});

describe('save timing', () => {
    it('saves once, with the latest Contenu, after changes close together', async () => {
        const page = openPage();

        page.change(text('a'));
        await wait(DELAY - 1);
        page.change(text('ab'));
        await wait(DELAY - 1);
        page.change(text('abc'));
        await wait(DELAY - 1);
        expect(saves).toEqual([]);
        await wait(1);
        await wait(DELAY * 10);

        expect(contents()).toEqual([text('abc')]);
    });

    it('saves again after a later change', async () => {
        const page = openPage();

        page.change(text('a'));
        await wait(DELAY);
        saves[0].resolve();
        page.change(text('ab'));
        await wait(DELAY);

        expect(contents()).toEqual([text('a'), text('ab')]);
    });

    it('saves nothing without a change, even on leave', async () => {
        const page = openPage();

        page.leave();
        await wait(DELAY * 10);

        expect(saves).toEqual([]);
    });

    it('never runs two saves at once, however the changes and the saves interleave', async () => {
        const page = openPage();

        for (let i = 0; i < 20; i++) {
            page.change(text(`v${i}`));
            await wait((i % 3) * DELAY);
            if (i % 2) saves.find((save) => save.isRunning)?.resolve();
        }
        let save: Save | undefined;
        while ((save = saves.find((save) => save.isRunning))) {
            save.resolve();
            await wait(DELAY * 2);
        }

        expect(maxRunning).toBe(1);
        expect(contents().at(-1)).toEqual(text('v19'));
    });
});

describe('leave', () => {
    it('shows the Contenu typed when returning to the Page', async () => {
        const first = openPage();
        first.change(text('typed'));
        first.leave();

        const second = openPage();

        expect(second.content).toEqual(text('typed'));
    });

    it('saves a pending Contenu at once', () => {
        const page = openPage();

        page.change(text('a'));
        page.leave();

        expect(contents()).toEqual([text('a')]);
    });

    it('saves the changes made after returning once the save of the left Page ends', async () => {
        const first = openPage();
        first.change(text('a'));
        first.leave();

        const second = openPage();
        second.change(text('ab'));
        await wait(DELAY * 2);
        expect(contents()).toEqual([text('a')]);

        saves[0].resolve();
        await wait(0);
        expect(contents()).toEqual([text('a'), text('ab')]);
        expect(maxRunning).toBe(1);
    });

    it('shows the initial Contenu of a Page with nothing to save', () => {
        const first = openPage();
        first.leave();

        expect(openPage().content).toEqual(text('server'));
    });

    it('forgets a kept Page once it is saved, so the server Contenu shows later', async () => {
        const first = openPage();
        first.change(text('typed'));
        first.leave();
        saves[0].resolve();
        await wait(0);

        expect(openPage(text('from server')).content).toEqual(
            text('from server'),
        );
    });

    it('keeps a Page until the save of the changes made during a save has ended', async () => {
        const first = openPage();
        first.change(text('a'));
        await wait(DELAY);
        first.change(text('ab'));
        first.leave();
        saves[0].resolve();
        await wait(0);

        expect(openPage(text('from server')).content).toEqual(text('ab'));
        saves[1].resolve();
        await wait(0);
        expect(openPage(text('from server')).content).toEqual(
            text('from server'),
        );
    });
});

describe('failure', () => {
    it('shows no failure while saves succeed', async () => {
        const page = openPage();

        page.change(text('a'));
        await wait(DELAY);
        saves[0].resolve();
        await wait(0);

        expect(page.hasFailed()).toBe(false);
    });

    it('shows the failure of a save, and tells the subscribers', async () => {
        const page = openPage();
        const seen: boolean[] = [];
        page.subscribe(() => seen.push(page.hasFailed()));

        page.change(text('a'));
        await wait(DELAY);
        saves[0].reject();
        await wait(0);

        expect(page.hasFailed()).toBe(true);
        expect(seen.at(-1)).toBe(true);
    });

    it('clears the failure once a later save succeeds', async () => {
        const page = openPage();
        const seen: boolean[] = [];
        page.subscribe(() => seen.push(page.hasFailed()));

        page.change(text('a'));
        await wait(DELAY);
        saves[0].reject();
        await wait(0);
        page.change(text('ab'));
        await wait(DELAY);
        saves[1].resolve();
        await wait(0);

        expect(page.hasFailed()).toBe(false);
        expect(seen.at(-1)).toBe(false);
    });

    it('keeps a Page whose save failed, with its failure and the Contenu typed', async () => {
        const first = openPage();
        first.change(text('typed'));
        first.leave();
        saves[0].reject();
        await wait(0);

        const second = openPage(text('from server'));

        expect(second.content).toEqual(text('typed'));
        expect(second.hasFailed()).toBe(true);
    });
});

describe('failure of a left Page', () => {
    it('is forgotten once a later save succeeds', async () => {
        const first = openPage();
        first.change(text('typed'));
        first.leave();
        saves[0].reject();
        await wait(0);

        const second = openPage(text('from server'));
        second.change(text('typed more'));
        await wait(DELAY);
        saves[1].resolve();
        await wait(0);

        expect(second.hasFailed()).toBe(false);
        expect(openPage(text('from server')).content).toEqual(
            text('from server'),
        );
    });
});

describe('separate Pages', () => {
    it('never share their Contenu or their failure', async () => {
        const one = openPage(text('one'), 'one');
        const two = openPage(text('two'), 'two');

        one.change(text('typed in one'));
        one.leave();
        saves[0].reject();
        await wait(0);

        expect(openPage(text('two'), 'two').content).toEqual(text('two'));
        expect(two.hasFailed()).toBe(false);
        expect(openPage(text('one'), 'one').content).toEqual(
            text('typed in one'),
        );
    });
});

describe('empty Contenu', () => {
    it('is passed through as the initial Contenu', () => {
        expect(openPage([]).content).toEqual([]);
    });
});

describe('tab close', () => {
    it('saves a pending Contenu at once and warns', () => {
        const page = openPage();
        page.change(text('a'));

        const { warns } = closeTab();

        expect(contents()).toEqual([text('a')]);
        expect(warns).toBe(true);
    });

    it('warns while a save is running', async () => {
        const page = openPage();
        page.change(text('a'));
        await wait(DELAY);

        expect(closeTab().warns).toBe(true);
    });

    it('counts the unsaved Contenu of a Page left', () => {
        const page = openPage();
        page.change(text('a'));
        page.leave();

        expect(closeTab().warns).toBe(true);
    });

    it('counts the unsaved Contenu of several Pages left', async () => {
        const one = openPage(text('one'), 'one');
        const two = openPage(text('two'), 'two');
        one.change(text('a'));
        two.change(text('b'));
        one.leave();
        two.leave();

        expect(closeTab().warns).toBe(true);
        saves[0].resolve();
        await wait(0);
        expect(closeTab().warns).toBe(true);
        saves[1].resolve();
        await wait(0);
        expect(closeTab().warns).toBe(false);
    });

    it('listens to nothing before a change', () => {
        openPage();

        expect(listeners.size).toBe(0);
    });

    it('leaves no listener once everything is saved', async () => {
        const page = openPage();
        page.change(text('a'));
        expect(listeners.size).toBe(1);

        await wait(DELAY);
        saves[0].resolve();
        await wait(0);

        expect(listeners.size).toBe(0);
        expect(closeTab().warns).toBe(false);
    });

    it('keeps warning after a failed save, until a later save succeeds', async () => {
        const page = openPage();
        page.change(text('a'));
        await wait(DELAY);
        saves[0].reject();
        await wait(0);

        expect(closeTab().warns).toBe(true);

        page.change(text('ab'));
        await wait(DELAY);
        saves[1].resolve();
        await wait(0);

        expect(closeTab().warns).toBe(false);
    });
});
