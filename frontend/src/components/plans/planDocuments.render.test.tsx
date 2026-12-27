import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PLAN_DOCUMENT_MAX_BYTES,
  PLAN_DOCUMENTS,
  UnreadablePhotoError,
  type TripPlanView,
} from "@logjam/shared";

import { uploadPlanFile } from "../../plansApi";
import { downloadFile } from "../sidebar/panels/mapsModel";
import PlanAddFilesDialog from "./PlanAddFilesDialog";
import PlanItems from "./PlanItems";

const noPicking = {
  selectable: [],
  selectedIds: [],
  selecting: false,
  toggle: () => {},
};
const toast = { done: vi.fn(), error: vi.fn() };
vi.mock("../feedback/ToastProvider", () => ({ useToast: () => toast }));
vi.mock("../../plansApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../plansApi")>()),
  uploadPlanFile: vi.fn(async () => ({})),
}));
vi.mock("../sidebar/panels/mapsModel", () => ({ downloadFile: vi.fn() }));

// jsdom has no modal dialogs, and no Popover API.
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute("open");
};
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Object.assign(HTMLElement.prototype, {
  showPopover(this: HTMLElement) {
    this.removeAttribute("popover");
  },
  hidePopover() {},
  togglePopover() {},
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const file = (id: string, mediaType: string, filename: string) => ({
  kind: "media",
  id,
  addedBy: { id: "bob", username: "bob" },
  item: { id, mediaType, filename, displayName: null, displayUrl: `see/${id}` },
  downloadUrl: `save/${id}`,
});
const plan = {
  id: "p1",
  myRole: "member",
  archivedAt: null,
  places: [],
  routes: [],
  files: [
    file("gpx", "application/gpx+xml", "Exit.gpx"),
    file("pdf", "application/pdf", "Notes.pdf"),
    file("jpg", "image/jpeg", "Anchor.jpg"),
  ],
} as unknown as TripPlanView;

const renderItems = () =>
  render(
    <PlanItems
      picking={noPicking}
      pointPick={{ onPickPoint: () => {}, picking: false }}
      plan={plan}
      myUserId="alice"
      onChanged={() => {}}
      onSaved={() => {}}
      add={null}
      onAdd={() => {}}
      onView={() => {}}
    />,
  );

describe("a plan's photos and PDFs in its list", () => {
  // Mutation: open the PDF with downloadFile, and the page navigates away to
  // it; drop `external`, and the PDF replaces it.
  it("opens a PDF in its own tab and a photo in the viewer", () => {
    renderItems();
    const pdf = screen.getByRole("link", { name: "Notes.pdf" });
    expect(pdf.getAttribute("href")).toBe("see/pdf");
    expect(pdf.getAttribute("target")).toBe("_blank");
    expect(pdf.getAttribute("rel")).toContain("noopener");
    fireEvent.click(screen.getByRole("button", { name: "Anchor.jpg" }));
    const viewer = screen.getByRole("dialog", { name: "Media preview" });
    expect(
      within(viewer).getByRole("img", { name: "Anchor.jpg" }),
    ).toHaveProperty("src", expect.stringContaining("see/jpg"));
    expect(downloadFile).not.toHaveBeenCalled();
  });

  // Mutation: leave `mediaType` out of planItemVerbs' item, and Save a copy is
  // offered and refused; download displayUrl, and the PDF replaces the page.
  it("offers Download under its own name and no Save a copy", () => {
    renderItems();
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for Notes.pdf" }),
    );
    expect(screen.queryByRole("menuitem", { name: "Save a copy" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Download" }));
    expect(downloadFile).toHaveBeenCalledWith("save/pdf");
  });

  it("lists them apart from the ways", () => {
    renderItems();
    expect(
      screen.getAllByRole("heading").map((heading) => heading.textContent),
    ).toEqual([
      expect.stringContaining("Ways"),
      expect.stringContaining(PLAN_DOCUMENTS.title),
    ]);
  });
});

describe("Add photos or PDFs", () => {
  const pick = (files: File[]) => {
    const onAdded = vi.fn();
    const onClose = vi.fn();
    render(
      <PlanAddFilesDialog planId="p1" onAdded={onAdded} onClose={onClose} />,
    );
    // Said before anything is picked: who will see it.
    expect(screen.getByText(PLAN_DOCUMENTS.audience)).toBeTruthy();
    fireEvent.change(screen.getByTestId("plan-files-input"), {
      target: { files },
    });
    return { onAdded, onClose };
  };
  const pdf = () => new File(["%PDF"], "Notes.pdf", { type: "" });

  it("uploads each file and closes", async () => {
    const { onAdded, onClose } = pick([
      pdf(),
      new File(["x"], "a.jpg", { type: "image/jpeg" }),
    ]);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(vi.mocked(uploadPlanFile).mock.calls.map(([, p]) => p.mediaType))
      // No type from the browser: the extension says.
      .toEqual(["application/pdf", "image/jpeg"]);
    expect(onAdded).toHaveBeenCalledOnce();
    expect(toast.done).toHaveBeenCalledWith("1 file and 1 photo added.");
  });

  // Mutation: stop at the first failure, or close on one, and a file that
  // didn't go in is lost without a word.
  it("adds the good ones and says why each other one wasn't, staying open", async () => {
    vi.mocked(uploadPlanFile).mockRejectedValueOnce(new UnreadablePhotoError());
    const big = pdf();
    Object.defineProperty(big, "size", { value: PLAN_DOCUMENT_MAX_BYTES + 1 });
    const { onAdded, onClose } = pick([
      new File(["x"], "bad.jpg", { type: "image/jpeg" }),
      new File(["x"], "clip.mp4", { type: "video/mp4" }),
      big,
      pdf(),
    ]);
    await waitFor(() => expect(onAdded).toHaveBeenCalledOnce());
    expect(uploadPlanFile).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
    for (const why of [
      `bad.jpg: ${PLAN_DOCUMENTS.unreadablePhoto}`,
      `clip.mp4: ${PLAN_DOCUMENTS.wrongType}`,
      `Notes.pdf: ${PLAN_DOCUMENTS.tooBig}`,
    ])
      expect(screen.getByText(why)).toBeTruthy();
  });
});
