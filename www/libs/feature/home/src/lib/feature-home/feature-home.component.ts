import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  Inject,
  OnDestroy,
  OnInit,
  Optional,
} from "@angular/core";
import { CommonModule, DOCUMENT } from "@angular/common";
import { SearchBarComponent } from "@evaluator/feature-search-bar";
import { ResultsComponent } from "@evaluator/feature/results";
import {
  DataAccessPuppeteerModule,
  PuppeteerService,
} from "@evaluator/data-access-puppeteer";
import { concatMap, Subscription } from "rxjs";
import { Message, MessageResult } from "@evaluator/shared-types";
import {
  EVALUATOR_ANALYTICS,
  EvaluatorAnalytics,
  ResultsService,
} from "@evaluator/shared-services";
import { LoggingComponent } from "@evaluator/logging";
import { LoggingService } from "libs/feature/logging/src/lib/logging.service";

@Component({
  selector: "evaluator-feature-home",
  standalone: true,
  imports: [
    CommonModule,
    SearchBarComponent,
    ResultsComponent,
    DataAccessPuppeteerModule,
    LoggingComponent,
  ],
  providers: [ResultsService, LoggingService],
  templateUrl: "./feature-home.component.html",
  styleUrls: ["./feature-home.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomeComponent implements OnDestroy, OnInit {
  url!: string;
  fn!: string;
  fnAsString!: string;
  hasResponse!: boolean;
  screenshot!: string;
  screenshotsAvailable = true;

  private window: Window;
  private getMessageSubscription?: Subscription;
  private evaluationStartedAt = 0;
  private resultCount = 0;
  private evaluationFailed = false;

  constructor(
    private readonly puppeteerService: PuppeteerService,
    private readonly resultsService: ResultsService,
    private readonly changeDetectorRef: ChangeDetectorRef,
    @Inject(DOCUMENT) private readonly document: Document,
    private readonly loggingService: LoggingService,
    @Optional()
    @Inject(EVALUATOR_ANALYTICS)
    private readonly analytics: EvaluatorAnalytics | null,
  ) {
    this.window = this.document.defaultView as Window;
  }

  ngOnInit() {
    this.window?.localStorage &&
      (this.fn = this.window.localStorage.getItem("evaluator.fn") || "");
    this.window?.localStorage &&
      (this.fnAsString =
        this.window.localStorage.getItem("evaluator.fnAsString") || "");
    void fetch("/evaluate-meta.json")
      .then((r) => r.json())
      .then((body: { screenshots?: boolean }) => {
        this.screenshotsAvailable = body.screenshots !== false;
        this.changeDetectorRef.markForCheck();
      })
      .catch(() => {
        /* keep default true for local dev without gateway */
      });
  }

  private sendResults() {
    this.getMessageSubscription = this.puppeteerService
      .getMessage()
      .pipe(concatMap((message) => message))
      .subscribe((result: MessageResult | boolean | string) => {
        if (!result) {
          this.hasResponse = true;
          this.trackEvaluationComplete();
          // this.puppeteerService.terminateWorker();
        } else if (result && typeof result === "string") {
          if (this.isEvaluationError(result)) {
            this.trackEvaluationError();
          }
          result.includes("data:image")
            ? (this.screenshot = result)
            : this.loggingService.sendLog(result);
        } else {
          this.resultCount += 1;
          this.resultsService.sendResult(result as MessageResult);
        }
        this.changeDetectorRef.markForCheck();
      });
  }

  send(message: Message) {
    this.hasResponse = false;
    this.url = message.url;
    this.fn = message.fn;
    this.screenshot = "";
    this.resultCount = 0;
    this.evaluationFailed = false;
    this.evaluationStartedAt = Date.now();
    this.analytics?.track("evaluation_start", {
      target_host: targetHost(message.url),
      screenshots: this.screenshotsAvailable,
    });
    this.puppeteerService.sendMessage(message);
    this.sendResults();
    this.window?.localStorage &&
      this.window.localStorage.setItem("evaluator.fn", this.fn);
  }

  setFn(fnAsString: string) {
    this.hasResponse = false;
    this.url = "";
    this.fnAsString = fnAsString;
    this.analytics?.track("fn_set");
    this.window?.localStorage &&
      this.window.localStorage.setItem("evaluator.fnAsString", this.fnAsString);
  }

  ngOnDestroy(): void {
    this.getMessageSubscription && this.getMessageSubscription.unsubscribe();
  }

  private trackEvaluationComplete(): void {
    this.analytics?.track("evaluation_complete", {
      duration_ms: Date.now() - this.evaluationStartedAt,
      result_count: this.resultCount,
      has_screenshot: !!this.screenshot,
    });
  }

  private trackEvaluationError(): void {
    if (this.evaluationFailed) {
      return;
    }
    this.evaluationFailed = true;
    this.analytics?.track("evaluation_error");
  }

  private isEvaluationError(result: string): boolean {
    return (
      result.startsWith("error ") ||
      result.startsWith("isValidHttpUrl") ||
      result.startsWith("getNewPage err") ||
      result.startsWith("browser err")
    );
  }
}

function targetHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    try {
      return new URL(`https://${url}`).hostname;
    } catch {
      return "";
    }
  }
}
