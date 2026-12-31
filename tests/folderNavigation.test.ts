import { jest, describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { DEFAULT_SETTINGS, PluginSettings } from "../src/settings";

jest.mock(
    "obsidian",
    () => {
        class FuzzySuggestModal {
            app: any;
            limit = 10;
            constructor(app: any) {
                this.app = app;
            }
            setPlaceholder() {}
            close() {}
        }

        class Notice {
            constructor() {}
        }

        class View {}

        class TFolder {
            path: string;
            name: string;
            parent: TFolder | null;
            constructor(path: string, parent: TFolder | null = null) {
                this.path = path;
                this.parent = parent;
                this.name =
                    path === "/" || path === ""
                        ? ""
                        : path.split("/").pop() || "";
            }
            isRoot(): boolean {
                return this.path === "/" || this.path === "";
            }
        }

        return {
            FuzzySuggestModal,
            Notice,
            View,
            TFolder,
        };
    },
    { virtual: true },
);

import { FolderSuggestModal } from "../src/folderSuggestModal";

class FakeClassList {
    private classes = new Set<string>();

    constructor(initial: string[] = []) {
        initial.forEach((cls) => this.classes.add(cls));
    }

    add(cls: string): void {
        this.classes.add(cls);
    }

    remove(cls: string): void {
        this.classes.delete(cls);
    }

    contains(cls: string): boolean {
        return this.classes.has(cls);
    }
}

class FakeElement {
    classList: FakeClassList;
    attributes: Record<string, string>;
    children: FakeElement[] = [];
    parentElement: FakeElement | null = null;
    isConnected = true;
    click = jest.fn();
    scrollIntoView = jest.fn();

    constructor(
        classes: string[] = [],
        attributes: Record<string, string> = {},
    ) {
        this.classList = new FakeClassList(classes);
        this.attributes = { ...attributes };
    }

    appendChild(child: FakeElement): FakeElement {
        child.parentElement = this;
        this.children.push(child);
        return child;
    }

    getAttribute(name: string): string | null {
        return Object.prototype.hasOwnProperty.call(this.attributes, name)
            ? this.attributes[name]
            : null;
    }

    matches(selector: string): boolean {
        if (selector.startsWith(".")) {
            return this.classList.contains(selector.slice(1));
        }
        return false;
    }

    closest(selector: string): FakeElement | null {
        let current: FakeElement | null = this;
        while (current) {
            if (current.matches(selector)) {
                return current;
            }
            current = current.parentElement;
        }
        return null;
    }

    querySelectorAll(selector: string): FakeElement[] {
        const result: FakeElement[] = [];
        const walk = (node: FakeElement): void => {
            for (const child of node.children) {
                if (child.matches(selector)) {
                    result.push(child);
                }
                walk(child);
            }
        };
        walk(this);
        return result;
    }

    querySelector(selector: string): FakeElement | null {
        return this.querySelectorAll(selector)[0] || null;
    }
}

interface MockFolder {
    path: string;
    name: string;
    parent: MockFolder | null;
    isRoot: () => boolean;
}

function createFolder(path: string, parent: MockFolder | null = null): MockFolder {
    return {
        path,
        name: path === "/" || path === "" ? "" : path.split("/").pop() || "",
        parent,
        isRoot: () => path === "/" || path === "",
    };
}

function createFolderDom(
    path: string,
    collapsed: boolean,
): { folderEl: FakeElement; titleEl: FakeElement } {
    const folderEl = new FakeElement(
        collapsed ? ["nav-folder", "is-collapsed"] : ["nav-folder"],
    );
    const titleEl = new FakeElement(["nav-folder-title"], {
        "data-path": path,
    });
    titleEl.click.mockImplementation(() => {
        if (folderEl.classList.contains("is-collapsed")) {
            folderEl.classList.remove("is-collapsed");
        } else {
            folderEl.classList.add("is-collapsed");
        }
    });
    folderEl.appendChild(titleEl);
    return { folderEl, titleEl };
}

function createModalFixture(options: {
    folders: MockFolder[];
    fileItems?: Record<string, any>;
    containerEl?: FakeElement;
    revealLeaf?: jest.Mock<() => Promise<void>>;
    revealInFolder?: jest.Mock<(folder: any) => Promise<void> | void>;
    viewRevealInFolder?: jest.Mock<(folder: any) => Promise<void> | void>;
    settings?: Partial<PluginSettings>;
}) {
    const containerEl = options.containerEl || new FakeElement();
    const view: any = {
        containerEl,
    };
    if (options.fileItems !== undefined) {
        view.fileItems = options.fileItems;
    }
    if (options.viewRevealInFolder) {
        view.revealInFolder = options.viewRevealInFolder;
    }

    const leaf = { view };
    const revealLeaf =
        options.revealLeaf || jest.fn(async () => Promise.resolve());
    const fileExplorerInstance: any = {
        view,
        revealInFolder:
            options.revealInFolder || jest.fn(() => undefined),
    };

    const app: any = {
        vault: {
            getAllFolders: () => options.folders,
        },
        workspace: {
            getLeavesOfType: (type: string) =>
                type === "file-explorer" ? [leaf] : [],
            revealLeaf,
        },
        internalPlugins: {
            plugins: {
                "file-explorer": {
                    instance: fileExplorerInstance,
                },
            },
        },
    };

    const plugin: any = {
        settings: {
            ...DEFAULT_SETTINGS,
            folderHistory: {},
            ...options.settings,
        },
        saveSettings: jest.fn(async () => undefined),
    };

    const modal = new FolderSuggestModal(app, plugin);
    return { modal, app, plugin, view, containerEl, revealLeaf, fileExplorerInstance };
}

describe("FolderSuggestModal navigation and expansion", () => {
    const originalHTMLElement = (globalThis as any).HTMLElement;
    const originalDocument = (globalThis as any).document;

    beforeEach(() => {
        jest.useFakeTimers();
        (globalThis as any).HTMLElement = FakeElement;
        (globalThis as any).document = new FakeElement();
    });

    afterEach(() => {
        jest.runOnlyPendingTimers();
        jest.useRealTimers();
        (globalThis as any).HTMLElement = originalHTMLElement;
        (globalThis as any).document = originalDocument;
    });

    it("expands non-root parents and target via fileItems API even when DOM is virtualized (empty)", async () => {
        const root = createFolder("/");
        const project = createFolder("Projects", root);
        const target = createFolder("Projects/DeepFolder", project);

        const rootSetCollapsed = jest.fn();
        const projectItem = {
            collapsed: true,
            setCollapsed: jest.fn(function (this: any, val: boolean) {
                this.collapsed = val;
            }),
        };
        const targetItem = {
            collapsed: true,
            setCollapsed: jest.fn(function (this: any, val: boolean) {
                this.collapsed = val;
            }),
        };

        const { modal, fileExplorerInstance } = createModalFixture({
            folders: [root, project, target],
            fileItems: {
                "/": { collapsed: true, setCollapsed: rootSetCollapsed },
                Projects: projectItem,
                "Projects/DeepFolder": targetItem,
            },
        });

        const promise = (modal as any).navigateToFolder(target);
        await jest.advanceTimersByTimeAsync(600);
        await promise;

        expect(fileExplorerInstance.revealInFolder).toHaveBeenCalledWith(target);
        expect(rootSetCollapsed).not.toHaveBeenCalled();
        expect(projectItem.setCollapsed).toHaveBeenCalledWith(false);
        expect(targetItem.setCollapsed).toHaveBeenCalledWith(false);
        expect(projectItem.collapsed).toBe(false);
        expect(targetItem.collapsed).toBe(false);
    });

    it("expands and highlights only the matching path when duplicate folder names exist (API)", async () => {
        const root = createFolder("/");
        const projectA = createFolder("ProjectA", root);
        const notesA = createFolder("ProjectA/notes", projectA);
        const projectB = createFolder("ProjectB", root);
        const notesB = createFolder("ProjectB/notes", projectB);

        const domA = createFolderDom("ProjectA/notes", false);
        const domB = createFolderDom("ProjectB/notes", true);
        const containerEl = new FakeElement();
        containerEl.appendChild(domA.folderEl);
        containerEl.appendChild(domB.folderEl);

        const notesAItem = {
            collapsed: false,
            selfEl: domA.titleEl,
            el: domA.folderEl,
            setCollapsed: jest.fn(),
        };
        const notesBItem = {
            collapsed: true,
            selfEl: domB.titleEl,
            el: domB.folderEl,
            setCollapsed: jest.fn(function (this: any, val: boolean) {
                this.collapsed = val;
            }),
        };
        const projectBItem = {
            collapsed: true,
            setCollapsed: jest.fn(function (this: any, val: boolean) {
                this.collapsed = val;
            }),
        };

        const { modal } = createModalFixture({
            folders: [root, projectA, notesA, projectB, notesB],
            containerEl,
            fileItems: {
                ProjectA: { collapsed: false, setCollapsed: jest.fn() },
                "ProjectA/notes": notesAItem,
                ProjectB: projectBItem,
                "ProjectB/notes": notesBItem,
            },
        });

        const promise = (modal as any).navigateToFolder(notesB);
        await jest.advanceTimersByTimeAsync(10);
        await promise;

        expect(notesAItem.setCollapsed).not.toHaveBeenCalled();
        expect(projectBItem.setCollapsed).toHaveBeenCalledWith(false);
        expect(notesBItem.setCollapsed).toHaveBeenCalledWith(false);
        expect(domA.titleEl.classList.contains("nav-folder-title-highlighted")).toBe(false);
        expect(domB.titleEl.classList.contains("nav-folder-title-highlighted")).toBe(true);
        expect(domB.titleEl.scrollIntoView).toHaveBeenCalledWith({
            behavior: "smooth",
            block: "center",
        });

        await jest.advanceTimersByTimeAsync(2000);
        expect(domB.titleEl.classList.contains("nav-folder-title-highlighted")).toBe(false);
    });

    it("falls back to container-scoped DOM data-path click with retry and ignores other views", async () => {
        const root = createFolder("/");
        const projectA = createFolder("ProjectA", root);
        const notesA = createFolder("ProjectA/notes", projectA);
        const projectB = createFolder("ProjectB", root);
        const notesB = createFolder("ProjectB/notes", projectB);

        const containerEl = new FakeElement();
        const otherViewEl = new FakeElement();
        const doc = (globalThis as any).document as FakeElement;

        // Duplicate matching path in another view (e.g. bookmarks)
        const otherDom = createFolderDom("ProjectB/notes", true);
        otherViewEl.appendChild(otherDom.folderEl);
        doc.appendChild(otherViewEl);
        doc.appendChild(containerEl);

        // Parent folder already exists in the file explorer view
        const domProjectB = createFolderDom("ProjectB", false);
        containerEl.appendChild(domProjectB.folderEl);

        // Existing expanded folder with the same name inside file explorer
        const domA = createFolderDom("ProjectA/notes", false);
        containerEl.appendChild(domA.folderEl);

        // Target folder mounted asynchronously after 100ms
        const domB = createFolderDom("ProjectB/notes", true);
        setTimeout(() => {
            containerEl.appendChild(domB.folderEl);
        }, 100);

        const { modal } = createModalFixture({
            folders: [root, projectA, notesA, projectB, notesB],
            containerEl,
        });

        const promise = (modal as any).navigateToFolder(notesB);
        await jest.advanceTimersByTimeAsync(400);
        await promise;

        expect(otherDom.titleEl.click).not.toHaveBeenCalled();
        expect(domA.titleEl.click).not.toHaveBeenCalled();
        expect(domB.titleEl.click).toHaveBeenCalledTimes(1);
        expect(domB.folderEl.classList.contains("is-collapsed")).toBe(false);
        expect(domB.titleEl.classList.contains("nav-folder-title-highlighted")).toBe(true);
    });

    it("reveals and highlights without expanding when expandTargetFolder is false", async () => {
        const root = createFolder("/");
        const target = createFolder("Archive", root);
        const dom = createFolderDom("Archive", true);
        const containerEl = new FakeElement();
        containerEl.appendChild(dom.folderEl);

        const targetItem = {
            collapsed: true,
            selfEl: dom.titleEl,
            el: dom.folderEl,
            setCollapsed: jest.fn(),
        };

        const { modal, fileExplorerInstance } = createModalFixture({
            folders: [root, target],
            containerEl,
            fileItems: { Archive: targetItem },
            settings: { expandTargetFolder: false },
        });

        const promise = (modal as any).navigateToFolder(target);
        await jest.advanceTimersByTimeAsync(10);
        await promise;

        expect(fileExplorerInstance.revealInFolder).toHaveBeenCalledWith(target);
        expect(targetItem.setCollapsed).not.toHaveBeenCalled();
        expect(dom.titleEl.classList.contains("nav-folder-title-highlighted")).toBe(true);
    });

    it("awaits async revealLeaf and revealInFolder before expanding", async () => {
        const callOrder: string[] = [];
        const root = createFolder("/");
        const target = createFolder("Inbox", root);

        const revealLeaf = jest.fn(async () => {
            callOrder.push("revealLeaf:start");
            await new Promise((resolve) => setTimeout(resolve, 40));
            callOrder.push("revealLeaf:end");
        });

        const revealInFolder = jest.fn(async () => {
            callOrder.push("revealInFolder:start");
            await new Promise((resolve) => setTimeout(resolve, 40));
            callOrder.push("revealInFolder:end");
        });

        const targetItem = {
            collapsed: true,
            setCollapsed: jest.fn(() => {
                callOrder.push("setCollapsed");
            }),
        };

        const { modal } = createModalFixture({
            folders: [root, target],
            fileItems: { Inbox: targetItem },
            revealLeaf,
            revealInFolder,
        });

        const promise = (modal as any).navigateToFolder(target);
        await jest.advanceTimersByTimeAsync(1000);
        await promise;

        expect(callOrder).toEqual([
            "revealLeaf:start",
            "revealLeaf:end",
            "revealInFolder:start",
            "revealInFolder:end",
            "setCollapsed",
        ]);
    });
});
