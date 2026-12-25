import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  OnInit,
} from "@angular/core";
import { AnalyticsService, CONSENT_STORAGE_KEY } from "./analytics.service";

@Component({
  selector: "evaluator-consent-banner",
  standalone: true,
  templateUrl: "./consent-banner.component.html",
  styleUrls: ["./consent-banner.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConsentBannerComponent implements OnInit {
  visible = false;

  constructor(
    private readonly analytics: AnalyticsService,
    private readonly changeDetectorRef: ChangeDetectorRef,
    private readonly destroyRef: DestroyRef,
  ) {}

  ngOnInit(): void {
    this.syncVisibility();
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== CONSENT_STORAGE_KEY) {
        return;
      }
      this.syncVisibility();
    };
    window.addEventListener("storage", onStorage);
    this.destroyRef.onDestroy(() =>
      window.removeEventListener("storage", onStorage),
    );
  }

  accept(): void {
    this.analytics.grantAnalytics();
    this.visible = false;
  }

  reject(): void {
    this.analytics.denyAnalytics();
    this.visible = false;
  }

  private syncVisibility(): void {
    this.visible = this.analytics.needsBanner();
    this.changeDetectorRef.markForCheck();
  }
}
