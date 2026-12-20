import { InjectionToken } from "@angular/core";

export type AnalyticsParams = Record<string, string | number | boolean>;

export interface EvaluatorAnalytics {
  track(event: string, params?: AnalyticsParams): void;
}

export const EVALUATOR_ANALYTICS = new InjectionToken<EvaluatorAnalytics>(
  "evaluator.analytics",
);
