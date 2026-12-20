import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnInit,
} from "@angular/core";
import { AnalyticsService } from "./analytics.service";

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
  ) {}

  ngOnInit(): void {
    this.visible = this.analytics.needsBanner();
    this.changeDetectorRef.markForCheck();
  }

  accept(): void {
    this.analytics.grantAnalytics();
    this.visible = false;
  }

  reject(): void {
    this.analytics.denyAnalytics();
    this.visible = false;
  }
}
