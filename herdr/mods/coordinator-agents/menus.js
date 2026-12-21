// The agents list's popup menus: an agent's right-click menu and the sort menu.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, run, hc, shared, setShared, closeOverlay, props } from "herdr";
import { LABEL, palette, indexOf } from "./colors.js";

export const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const DEFAULT_SORT_ID = "grouped";
export const sortOf = () => SORTS.find((s) => s.id === (shared("agents.sort") ?? DEFAULT_SORT_ID)) ?? SORTS[0];

// An agent's right-click menu: pin or unpin it, and pick its color.
export function agentMenu(t, address) {
  const agent = agents().find((a) => a.address === address);
  const pinned = Boolean(agent?.pinned);
  const tab = agent?.tab;
  const mine = indexOf(terminals().find((x) => x.address === address)?.labels?.[LABEL]);
  const done = () => closeOverlay(props().overlay);
  return v_flex()
    .w_full()
    .p(5)
    .bg(t.popover)
    .text_size(12.8)
    .child(h_flex()
      .id("agent-pin")
      .h(31)
      .px(8)
      .gap(9)
      .rounded(7)
      .items_center()
      .text_color(t.foreground)
      .hover((el) => el.bg(t.hover))
      .on_click(() => {
        run("terminal.pin", { terminal: address, pinned: !pinned });
        done();
      })
      .child(svg(`mods/workspace-chrome/${pinned ? "pin-off" : "pin"}.svg`).size(14).flex_none().text_color(t.muted))
      .child(div().flex_1().child(pinned ? "Unpin" : "Pin to the top")))
    .when(Boolean(tab), (el) => el.child(h_flex()
      .id("agent-rename")
      .h(31)
      .px(8)
      .gap(9)
      .rounded(7)
      .items_center()
      .text_color(t.foreground)
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        done();
        run("tab.rename", { id: tab });
      })
      .child(svg("mods/workspace-chrome/square-pen.svg").size(14).flex_none().text_color(t.muted))
      .child(div().flex_1().child("Rename"))))
    .child(div().mx(3).my(4).h(1).bg(t.border))
    .child(div().px(8).pt(2).pb(6).text_size(11).text_color(t.dim).child("Color"))
    .child(h_flex().px(8).pb(5).flex_wrap().gap(8).children(palette(t).map((color, index) => div()
      .id(`color-${index}`)
      .size(24)
      .rounded(6)
      .bg(color)
      .cursor_pointer()
      .border(2)
      .border_color(index === mine ? t.foreground : color)
      .on_click(() => {
        hc(["label", address, `${LABEL}=${index}`]);
        done();
      }))));
}

export function sortMenu(t) {
  const on = sortOf().id;
  return v_flex()
    .w_full()
    .p(5)
    .bg(t.popover)
    .text_size(12.8)
    .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
    .children(SORTS.map((s) => h_flex()
      .id(`sort-${s.id}`)
      .h(31)
      .px(8)
      .gap(9)
      .rounded(7)
      .items_center()
      .text_color(t.foreground)
      .hover((el) => el.bg(t.hover))
      .on_click(() => {
        setShared("agents.sort", s.id);
        closeOverlay(props().overlay);
      })
      .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
      .child(div().flex_1().child(s.label))
      .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
}
