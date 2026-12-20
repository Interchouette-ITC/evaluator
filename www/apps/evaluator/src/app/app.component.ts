import { CommonModule, DOCUMENT, isPlatformBrowser } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  Inject,
  InjectionToken,
  PLATFORM_ID,
} from "@angular/core";
import { RouterModule } from "@angular/router";
import { AnalyticsService } from "./analytics.service";
import { ConsentBannerComponent } from "./consent-banner.component";

const imports = [CommonModule, RouterModule, ConsentBannerComponent];
@Component({
  selector: "evaluator-root",
  standalone: true,
  templateUrl: "./app.component.html",
  styleUrls: ["./app.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports,
})
export class AppComponent {
  private window!: Window;
  private isBrowser: boolean = isPlatformBrowser(this.platformId);
  mail = "Y29udGFjdEBpbnRlcmNob3VldHRlLm5ldA==";

  constructor(
    @Inject(PLATFORM_ID) private readonly platformId: InjectionToken<object>,
    @Inject(DOCUMENT) private readonly document: Document,
    private readonly analytics: AnalyticsService,
  ) {
    this.window = this.document.defaultView as Window;
    this.analytics.init();
  }

  atob(value: string) {
    return this.isBrowser && this.window?.atob(value);
  }

  onContactClick(): void {
    this.analytics.track("contact_click");
  }

  onOutboundClick(linkDomain: "linkedin" | "github"): void {
    this.analytics.track("outbound_itc_click", { link_domain: linkDomain });
  }
}
