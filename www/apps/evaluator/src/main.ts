import { enableProdMode } from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import { provideHttpClient } from "@angular/common/http";
import { provideAnimations } from "@angular/platform-browser/animations";
import { provideRouter, Routes } from "@angular/router";
import { EVALUATOR_ANALYTICS } from "@evaluator/shared-services";
import { AppComponent } from "./app/app.component";
import { AnalyticsService } from "./app/analytics.service";
import { environment } from "./environments/environment";

if (environment.production) {
  enableProdMode();
}

const ROUTES: Routes = [
  {
    path: "",
    loadChildren: () =>
      import("@evaluator/feature-home").then((m) => m.FEATUREHOME_ROUTES),
  },
];

bootstrapApplication(AppComponent, {
  providers: [
    provideHttpClient(),
    provideAnimations(),
    provideRouter(ROUTES),
    { provide: EVALUATOR_ANALYTICS, useExisting: AnalyticsService },
  ],
}).catch((err) => console.error(err));
