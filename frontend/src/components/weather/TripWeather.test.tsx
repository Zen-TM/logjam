import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TRIP_PAGE, WEATHER } from "@logjam/shared";
import { TripWeather } from "./TripWeather";

// Made-up places around Katoomba, a published town.
const katoomba = {
  name: "Katoomba",
  latitude: -33.71234,
  longitude: 150.31188,
  elevation: 1013,
};
const far = { ...katoomba, name: "Far", latitude: -34.2 };
const date = "2026-10-18";

function answer() {
  const time = Array.from({ length: 8 }, (_, i) => `2026-10-${11 + i}`);
  const fill = (n: number) => time.map(() => n);
  return {
    daily: {
      time,
      weather_code: fill(3),
      temperature_2m_max: fill(20),
      temperature_2m_min: fill(8),
      precipitation_sum: fill(1),
      wind_speed_10m_max: fill(10),
    },
  };
}

function stubFetch() {
  const fetch = vi.fn(async () => Response.json(answer()));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const requested = (fetch: ReturnType<typeof stubFetch>) =>
  (fetch.mock.calls as unknown as [string][]).map(([url]) => new URL(url));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TripWeather", () => {
  // ADR 0038's boundary, with the date its 2026-12-10 update adds. Mutation
  // that turns it red: fetch on mount, or send a place's own coordinates.
  it("asks nothing until pressed, then sends the cell and the date", async () => {
    const fetch = stubFetch();
    render(<TripWeather places={[katoomba]} date={date} />);
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: TRIP_PAGE.copy.weatherShow }),
    );
    await act(async () => {});
    const [url] = requested(fetch);
    expect(requested(fetch)).toHaveLength(1);
    expect(url.search).not.toContain("71234");
    expect(url.searchParams.get("end_date")).toBe(date);
    expect(await screen.findByText(WEATHER.copy.tripDay)).toBeTruthy();
    expect(screen.getByText(WEATHER.copy.tripBefore)).toBeTruthy();
    expect(screen.getByText(WEATHER.copy.credit)).toBeTruthy();
  });

  // Mutation that turns it red: title the rows by name for one cell, or ask
  // once for the whole trip.
  it("draws a row per cell, titled with its places, when the trip spans cells", async () => {
    const fetch = stubFetch();
    render(<TripWeather places={[katoomba, far]} date={date} />);
    fireEvent.click(
      screen.getByRole("button", { name: TRIP_PAGE.copy.weatherShow }),
    );
    expect(await screen.findByText("Katoomba")).toBeTruthy();
    expect(screen.getByText("Far")).toBeTruthy();
    expect(requested(fetch)).toHaveLength(2);
  });

  it("draws nothing with no place, or for a trip still to come", () => {
    const { container, rerender } = render(
      <TripWeather places={[]} date={date} />,
    );
    expect(container.innerHTML).toBe("");
    rerender(<TripWeather places={[katoomba]} date="2999-01-01" />);
    expect(container.innerHTML).toBe("");
  });

  it("shows a failure as the contract's words", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 503 })),
    );
    render(<TripWeather places={[katoomba]} date={date} />);
    fireEvent.click(
      screen.getByRole("button", { name: TRIP_PAGE.copy.weatherShow }),
    );
    expect(await screen.findByText(WEATHER.copy.failed)).toBeTruthy();
  });
});
