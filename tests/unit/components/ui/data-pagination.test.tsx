/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import {
  DataPagination,
  pageWindow,
  usePagedList,
} from "@/components/ui/data-pagination";

afterEach(() => {
  cleanup();
});

function numberLabels(): string[] {
  const nav = screen.getByRole("navigation", { name: "Pagination" });
  return [...nav.querySelectorAll('[aria-label^="Page "]')].map((el) => (el.getAttribute("aria-label") ?? "").replace("Page ", ""));
}

/** A control that is disabled: the disabled attribute, or aria-disabled (the control keeps focus). */
function isDisabled(el: Element): boolean {
  return (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true";
}

describe("pageWindow", () => {
  it("returns every page when they all fit without gaps", () => {
    expect(pageWindow(1, 1)).toEqual([1]);
    expect(pageWindow(3, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(pageWindow(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("returns an empty strip when there are no pages", () => {
    expect(pageWindow(1, 0)).toEqual([]);
    expect(pageWindow(1, -3)).toEqual([]);
    expect(pageWindow(1, Number.NaN)).toEqual([]);
  });

  it("shows only the trailing gap near the start", () => {
    expect(pageWindow(1, 10)).toEqual([1, 2, 3, 4, 5, "ellipsis-end", 10]);
    expect(pageWindow(2, 10)).toEqual([1, 2, 3, 4, 5, "ellipsis-end", 10]);
    expect(pageWindow(3, 10)).toEqual([1, 2, 3, 4, 5, "ellipsis-end", 10]);
  });

  it("shows both gaps around a middle page", () => {
    expect(pageWindow(5, 10)).toEqual([1, "ellipsis-start", 4, 5, 6, "ellipsis-end", 10]);
    expect(pageWindow(6, 12)).toEqual([1, "ellipsis-start", 5, 6, 7, "ellipsis-end", 12]);
  });

  it("shows only the leading gap near the end", () => {
    expect(pageWindow(10, 10)).toEqual([1, "ellipsis-start", 6, 7, 8, 9, 10]);
    expect(pageWindow(8, 10)).toEqual([1, "ellipsis-start", 6, 7, 8, 9, 10]);
    expect(pageWindow(7, 10)).toEqual([1, "ellipsis-start", 6, 7, 8, 9, 10]);
  });

  it("shows a single hidden page instead of a one-page gap", () => {
    // Current page 4 of 9 with one sibling: page 2 would be the lone hidden page on the left, so it is shown rather than replaced by an ellipsis.
    expect(pageWindow(4, 9)).toEqual([1, 2, 3, 4, 5, "ellipsis-end", 9]);
  });

  it("keeps the same slot count across the middle of a long strip", () => {
    const counts = Array.from({ length: 20 }, (_, i) => pageWindow(i + 1, 20).length);
    expect(new Set(counts)).toEqual(new Set([7]));
  });

  it("honours siblings and boundaries", () => {
    expect(pageWindow(10, 20, 2, 2)).toEqual([
      1,
      2,
      "ellipsis-start",
      8,
      9,
      10,
      11,
      12,
      "ellipsis-end",
      19,
      20,
    ]);
    expect(pageWindow(1, 20, 0, 1)).toEqual([1, 2, 3, "ellipsis-end", 20]);
  });

  it("clamps the current page into range", () => {
    expect(pageWindow(99, 10)).toEqual(pageWindow(10, 10));
    expect(pageWindow(-4, 10)).toEqual(pageWindow(1, 10));
  });
});

describe("DataPagination", () => {
  it("shows the summary line and disables first and previous on page 1", () => {
    render(<DataPagination page={1} pageSize={10} total={45} itemLabel="attributes" onPageChange={vi.fn()} />);

    expect(screen.getByText(/Showing 1–10 of 45 attributes/)).toBeTruthy();
    expect(isDisabled(screen.getByRole("button", { name: "First page" }))).toBe(true);
    expect(isDisabled(screen.getByRole("button", { name: "Previous page" }))).toBe(true);
    expect(isDisabled(screen.getByRole("button", { name: "Next page" }))).toBe(false);
    expect(isDisabled(screen.getByRole("button", { name: "Last page" }))).toBe(false);
  });

  it("labels the navigation and marks the current page", () => {
    render(<DataPagination page={2} pageSize={10} total={45} onPageChange={vi.fn()} />);

    const nav = screen.getByRole("navigation", { name: "Pagination" });
    const current = nav.querySelector('[aria-current="page"]');
    expect(current?.textContent).toBe("2");
    expect(within(nav).getByRole("button", { name: "Page 1" }).getAttribute("aria-current")).toBeNull();
    expect(within(nav).queryByRole("button", { name: "Page 2" })).toBeNull();
  });

  it("renders ellipsis windows and moves to a page when clicked", () => {
    const onPageChange = vi.fn();
    render(<DataPagination page={5} pageSize={10} total={100} onPageChange={onPageChange} />);

    expect(numberLabels()).toEqual(["1", "4", "5", "6", "10"]);
    expect(screen.getAllByText("More pages").length).toBe(2);

    fireEvent.click(screen.getByRole("button", { name: "Page 6" }));
    expect(onPageChange).toHaveBeenCalledWith(6);
  });

  it("moves with first, previous, next and last", () => {
    const onPageChange = vi.fn();
    render(<DataPagination page={5} pageSize={10} total={100} onPageChange={onPageChange} />);

    fireEvent.click(screen.getByRole("button", { name: "First page" }));
    expect(onPageChange).toHaveBeenLastCalledWith(1);
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    expect(onPageChange).toHaveBeenLastCalledWith(4);
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(onPageChange).toHaveBeenLastCalledWith(6);
    fireEvent.click(screen.getByRole("button", { name: "Last page" }));
    expect(onPageChange).toHaveBeenLastCalledWith(10);
  });

  it("disables next and last on the final page", () => {
    render(<DataPagination page={5} pageSize={10} total={45} onPageChange={vi.fn()} />);

    expect(isDisabled(screen.getByRole("button", { name: "Next page" }))).toBe(true);
    expect(isDisabled(screen.getByRole("button", { name: "Last page" }))).toBe(true);
  });

  it("disables every control when disabled", () => {
    render(<DataPagination page={3} pageSize={10} total={100} disabled onPageChange={vi.fn()} onPageSizeChange={vi.fn()} />);

    const buttons = screen.getAllByRole("button");
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(isDisabled(button)).toBe(true);
    }
    expect((screen.getByRole("combobox", { name: "Per page" }) as HTMLSelectElement).disabled).toBe(true);
  });

  it("clamps the page into range when the total shrinks", () => {
    const onPageChange = vi.fn();
    const { rerender } = render(<DataPagination page={9} pageSize={10} total={100} onPageChange={onPageChange} />);
    expect(onPageChange).not.toHaveBeenCalled();

    rerender(<DataPagination page={9} pageSize={10} total={35} onPageChange={onPageChange} />);
    expect(onPageChange).toHaveBeenCalledWith(4);
    expect(screen.getByText(/Showing 31–35 of 35 items/)).toBeTruthy();
  });

  it("clamps the page when the page size grows", () => {
    const onPageChange = vi.fn();
    const { rerender } = render(<DataPagination page={4} pageSize={10} total={100} onPageChange={onPageChange} />);

    rerender(<DataPagination page={4} pageSize={50} total={100} onPageChange={onPageChange} />);
    expect(onPageChange).toHaveBeenCalledWith(2);
  });

  it("changing the page size reports the new size and returns to page 1", () => {
    const onPageChange = vi.fn();
    const onPageSizeChange = vi.fn();
    render(
      <DataPagination
        page={3}
        pageSize={10}
        total={200}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />,
    );

    const select = screen.getByRole("combobox", { name: "Per page" }) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["10", "25", "50", "100"]);
    fireEvent.change(select, { target: { value: "50" } });

    expect(onPageSizeChange).toHaveBeenCalledWith(50);
    expect(onPageChange).toHaveBeenCalledWith(1);
  });

  it("does not hide the page size control unless total fits the smallest size", () => {
    const { rerender } = render(
      <DataPagination page={1} pageSize={10} total={10} onPageChange={vi.fn()} onPageSizeChange={vi.fn()} />,
    );
    expect(screen.queryByRole("navigation")).toBeNull();

    rerender(
      <DataPagination page={1} pageSize={10} total={10} alwaysShow onPageChange={vi.fn()} onPageSizeChange={vi.fn()} />,
    );
    expect(screen.getByRole("navigation")).toBeTruthy();
  });

  it("hides itself when everything fits on the smallest page size", () => {
    const { container } = render(<DataPagination page={1} pageSize={10} total={7} onPageChange={vi.fn()} />);
    expect(container.innerHTML).toBe("");
  });

  it("uses an explicit page size option list", () => {
    render(
      <DataPagination
        page={1}
        pageSize={5}
        total={40}
        pageSizeOptions={[5, 15]}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );
    const select = screen.getByRole("combobox", { name: "Per page" }) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["5", "15"]);
  });

  it("renders links with hrefs when getPageHref is given", () => {
    const onPageChange = vi.fn();
    render(
      <DataPagination
        page={1}
        pageSize={10}
        total={45}
        getPageHref={(p) => `/attributes?page=${p}`}
        onPageChange={onPageChange}
      />,
    );

    const next = screen.getByRole("link", { name: "Next page" });
    expect(next.getAttribute("href")).toBe("/attributes?page=2");
    expect(screen.getByRole("link", { name: "Page 3" }).getAttribute("href")).toBe("/attributes?page=3");

    const previous = screen.getByText("Previous").closest("[aria-disabled]");
    expect(previous?.getAttribute("aria-disabled")).toBe("true");
    expect(previous?.tagName).toBe("SPAN");
    expect(screen.queryByRole("link", { name: "Previous page" })).toBeNull();
    // Link paging navigates through the browser, so the state callback is not used.
    expect(onPageChange).not.toHaveBeenCalled();
  });
});

describe("usePagedList", () => {
  const items = Array.from({ length: 23 }, (_, i) => `item-${i + 1}`);

  it("pages an in-memory array", () => {
    const { result } = renderHook(() => usePagedList(items, { pageSize: 10 }));

    expect(result.current.total).toBe(23);
    expect(result.current.totalPages).toBe(3);
    expect(result.current.page).toBe(1);
    expect(result.current.pageItems).toEqual(items.slice(0, 10));

    act(() => result.current.setPage(3));
    expect(result.current.page).toBe(3);
    expect(result.current.pageItems).toEqual(["item-21", "item-22", "item-23"]);
  });

  it("clamps setPage into range", () => {
    const { result } = renderHook(() => usePagedList(items, { pageSize: 10 }));

    act(() => result.current.setPage(42));
    expect(result.current.page).toBe(3);
    act(() => result.current.setPage(0));
    expect(result.current.page).toBe(1);
  });

  it("changing the page size resets to page 1", () => {
    const { result } = renderHook(() => usePagedList(items, { pageSize: 10 }));
    act(() => result.current.setPage(2));

    act(() => result.current.setPageSize(25));
    expect(result.current.pageSize).toBe(25);
    expect(result.current.page).toBe(1);
    expect(result.current.pageItems).toHaveLength(23);
  });

  it("resets to page 1 when a reset key changes", () => {
    const { result, rerender } = renderHook(
      ({ query }: { query: string }) => usePagedList(items, { pageSize: 10, resetKeys: [query] }),
      { initialProps: { query: "" } },
    );
    act(() => result.current.setPage(3));
    expect(result.current.page).toBe(3);

    rerender({ query: "item-1" });
    expect(result.current.page).toBe(1);
  });

  it("keeps the page when reset keys do not change", () => {
    const { result, rerender } = renderHook(
      ({ query }: { query: string }) => usePagedList(items, { pageSize: 10, resetKeys: [query] }),
      { initialProps: { query: "a" } },
    );
    act(() => result.current.setPage(2));

    rerender({ query: "a" });
    expect(result.current.page).toBe(2);
  });

  it("clamps the page when the array shrinks", () => {
    const { result, rerender } = renderHook(
      ({ list }: { list: string[] }) => usePagedList(list, { pageSize: 10 }),
      { initialProps: { list: items } },
    );
    act(() => result.current.setPage(3));

    rerender({ list: items.slice(0, 12) });
    expect(result.current.page).toBe(2);
    expect(result.current.pageItems).toEqual(["item-11", "item-12"]);
  });

  it("drives DataPagination end to end", () => {
    function Harness() {
      const paged = usePagedList(items, { pageSize: 10 });
      return (
        <>
          <ul>
            {paged.pageItems.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <DataPagination
            page={paged.page}
            pageSize={paged.pageSize}
            total={paged.total}
            onPageChange={paged.setPage}
            onPageSizeChange={paged.setPageSize}
          />
        </>
      );
    }
    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: "Last page" }));
    expect(screen.getByText("item-21")).toBeTruthy();
    expect(screen.queryByText("item-1")).toBeNull();
    expect(screen.getByText(/Showing 21–23 of 23 items/)).toBeTruthy();
  });
});

