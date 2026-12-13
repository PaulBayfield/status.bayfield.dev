// Status's formats, added to the shared ones (@paulbayfield/ui): lists, and check times that show
// the day only when it isn't today.

import type { Formats, Lang } from "@paulbayfield/ui";

export function statusFormats(lang: Lang, shared: Formats) {
  const { locale } = shared;
  void lang;
  const dateTime = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const list = new Intl.ListFormat(locale, { type: "conjunction" });

  return {
    list: (items: string[]) => list.format(items),
    dateTime: (t: string | Date | number) => dateTime.format(new Date(t)),
    /** "14:03:12" today, "2 Nov, 14:03" before. */
    time: (t: string | Date | number) => {
      const d = new Date(t);
      return d.toDateString() === new Date().toDateString() ? time.format(d) : dateTime.format(d);
    },
  };
}
