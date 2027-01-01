import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUG_REPORT } from "@logjam/shared";

import { reportBug } from "../../placeUtils";
import BugReportDialog from "./BugReportDialog";

const toast = { done: vi.fn(), error: vi.fn() };
vi.mock("../feedback/ToastProvider", () => ({ useToast: () => toast }));
vi.mock("../../placeUtils", () => ({ reportBug: vi.fn(async () => {}) }));

HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close = function () {
  this.removeAttribute("open");
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: false }), {
    target: { value },
  });
const send = () =>
  fireEvent.click(screen.getByRole("button", { name: BUG_REPORT.send }));

describe("BugReportDialog", () => {
  // Mutation: drop `version` or `surface` from the request.
  it("sends what was typed with the browser, and says thanks", async () => {
    const onClose = vi.fn();
    render(<BugReportDialog open onClose={onClose} />);
    type(BUG_REPORT.whatLabel, " The map is blank ");
    type(BUG_REPORT.stepsLabel, "Open the map");
    send();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(reportBug).toHaveBeenCalledWith({
      surface: "web",
      what: "The map is blank",
      steps: "Open the map",
      version: navigator.userAgent,
    });
    expect(toast.done).toHaveBeenCalledWith(BUG_REPORT.thanks);
  });

  // Mutation: send without checking `what`.
  it("asks what happened before it sends", () => {
    render(<BugReportDialog open onClose={vi.fn()} />);
    send();
    expect(screen.getByText(BUG_REPORT.whatMissing)).toBeTruthy();
    expect(reportBug).not.toHaveBeenCalled();
  });

  // Mutation: close on a failed send, and the report is lost.
  it("keeps what was typed when the send fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(reportBug).mockRejectedValueOnce(new Error("no"));
    const onClose = vi.fn();
    render(<BugReportDialog open onClose={onClose} />);
    type(BUG_REPORT.whatLabel, "The map is blank");
    send();
    expect((await screen.findByRole("alert")).textContent).toContain(
      BUG_REPORT.failed,
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("The map is blank")).toBeTruthy();
  });
});
