/** The period of a review, as dates in the time zone of the person who submitted it. */
export function period(review: {
  readonly periodStart: number;
  readonly periodEnd: number;
  readonly timeZone: string;
}) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: review.timeZone,
    dateStyle: "medium",
  }).formatRange(review.periodStart, review.periodEnd);
}

/** A moment as a date and a time in a time zone, with the name of the zone. */
export function moment(at: number, timeZone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(at);
}
