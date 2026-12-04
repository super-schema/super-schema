// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { DeliveryStatusChip } from "@/components/custom/deployments/DeliveryStatusChip";

afterEach(cleanup);

it("renders the word, the tone and an icon so the chip never relies on colour alone", () => {
  const { container } = render(<DeliveryStatusChip status={{ tone: "red", word: "Checks failed", icon: "x" }} />);
  const chip = screen.getByTestId("status-chip");
  expect(chip).toHaveAttribute("data-tone", "red");
  expect(chip).toHaveTextContent("Checks failed");
  expect(container.querySelector("svg")).not.toBeNull();
});
