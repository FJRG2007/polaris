package app.polaris.tv;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioManager;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;

/**
 * When this TV looks for a newer build and when it installs one on its own. The rules are pure functions; the
 * rest hands them this TV's state.
 *
 * Scheduled with the platform's JobScheduler, which runs with another app in front and needs no library
 * (https://developer.android.com/reference/android/app/job/JobScheduler); Home's own minute tick, screen off
 * and the screensaver ask sooner. The install asks nobody from Android 12 on (see {@link SelfUpdateRun}), and
 * only happens while nobody is using the TV, as the platform's gentle update constraints intend
 * (https://developer.android.com/reference/android/content/pm/PackageInstaller.InstallConstraints).
 */
final class AutoUpdate {

    static final long CHECK_EVERY_MS = 4 * 60 * 60_000L;
    /** How soon to ask again after the instance could not be reached. */
    static final long RETRY_MS = 15 * 60_000L;
    /** How long Home must go untouched before it may be replaced under the person. */
    static final long HOME_IDLE_MS = 10 * 60_000L;
    /** A version that failed to install on its own is not tried again for this long. */
    static final long HELD_MS = 24 * 60 * 60_000L;
    private static final long JOB_EVERY_MS = 30 * 60_000L;
    private static final int JOB_ID = 0x7570;

    enum Step { NOTHING, CHECK, INSTALL }

    enum Notice { NONE, AVAILABLE, INSTALL, UPDATING }

    /** Set by Home and by the screensaver, all on the main thread. */
    private static volatile boolean homeInFront;
    private static volatile boolean dreaming;
    private static volatile long touchedAt;
    private static Runnable noticeListener;
    /** Uptime before which an install that could not reach the instance is not tried again. */
    private static long retryAt;

    private AutoUpdate() {}

    /** Whether replacing this app now would interrupt nobody. Anything playing sound always counts as use. */
    static boolean idle(boolean screenOn, boolean screensaver, boolean audioPlaying, boolean homeInFront,
                        long untouchedMs) {
        if (audioPlaying) return false;
        if (!screenOn || screensaver) return true;
        return homeInFront && untouchedMs >= HOME_IDLE_MS;
    }

    /**
     * {@code newer}: the last check saw a newer build. {@code canInstall}: it can go in without asking, and no
     * recent attempt at it failed.
     */
    static Step decide(long now, long checkedAt, boolean newer, boolean canInstall, boolean idle) {
        if (newer && canInstall && idle) return Step.INSTALL;
        // A clock that moved back asks again rather than waiting for it to catch up.
        boolean due = checkedAt == 0 || now < checkedAt || now - checkedAt >= CHECK_EVERY_MS;
        return due ? Step.CHECK : Step.NOTHING;
    }

    static boolean held(String version, String heldVersion, long heldAt, long now) {
        return version != null && version.equals(heldVersion) && now >= heldAt && now - heldAt < HELD_MS;
    }

    static Notice notice(boolean running, boolean newer, boolean installsAlone) {
        if (running) return Notice.UPDATING;
        if (!newer) return Notice.NONE;
        return installsAlone ? Notice.AVAILABLE : Notice.INSTALL;
    }

    static void schedule(Context context) {
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (jobs == null || jobs.getPendingJob(JOB_ID) != null) return;
        jobs.schedule(new JobInfo.Builder(JOB_ID, new ComponentName(context, UpdateJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(JOB_EVERY_MS)
                .build());
    }

    static void homeInFront(boolean front) {
        homeInFront = front;
        if (front) touched();
    }

    static void touched() {
        touchedAt = SystemClock.elapsedRealtime();
    }

    static void dreaming(boolean on) {
        dreaming = on;
    }

    /** Home's notice redraws through this; null when Home is gone. Main thread. */
    static void onNotice(Runnable listener) {
        noticeListener = listener;
    }

    static void changed() {
        if (noticeListener != null) noticeListener.run();
    }

    static Notice notice(Context context) {
        String newest = SelfUpdateRun.newest(context);
        boolean newer = newer(newest);
        return notice(SelfUpdateRun.running(), newer, newer && installsAlone(context, newest));
    }

    static boolean idle(Context context) {
        PowerManager power = context.getSystemService(PowerManager.class);
        AudioManager audio = context.getSystemService(AudioManager.class);
        return idle(power == null || power.isInteractive(), dreaming, audio != null && audio.isMusicActive(),
                homeInFront, SystemClock.elapsedRealtime() - touchedAt);
    }

    /** Checks or installs, as due. Main thread; {@code done} runs once nothing is left of this pass. */
    static void tick(Context context, Runnable done) {
        Context app = context.getApplicationContext();
        if (!PolarisLink.anyConnected(app) || SelfUpdateRun.running()) {
            finish(done);
            return;
        }
        String newest = SelfUpdateRun.newest(app);
        SharedPreferences prefs = SelfUpdateRun.prefs(app);
        Step step = decide(System.currentTimeMillis(), prefs.getLong(SelfUpdateRun.CHECKED_AT, 0), newer(newest),
                installsAlone(app, newest), idle(app));
        if (step == Step.INSTALL && SystemClock.elapsedRealtime() >= retryAt) {
            boolean started = SelfUpdateRun.startAutomatic(app, result -> {
                if (result.outcome == SelfUpdate.Outcome.UNREACHABLE
                        || result.outcome == SelfUpdate.Outcome.RATE_LIMITED) {
                    retryAt = SystemClock.elapsedRealtime() + RETRY_MS;
                }
                changed();
                finish(done);
            });
            if (!started) finish(done);
            changed();
        } else if (step == Step.CHECK) {
            // Before the answer, so the next tick does not ask a second time while this one is out.
            prefs.edit().putLong(SelfUpdateRun.CHECKED_AT, System.currentTimeMillis()).apply();
            SelfUpdateRun.check(app, result -> {
                if (result.outcome == SelfUpdate.Outcome.UNREACHABLE
                        || result.outcome == SelfUpdate.Outcome.RATE_LIMITED) {
                    prefs.edit().putLong(SelfUpdateRun.CHECKED_AT,
                            System.currentTimeMillis() - CHECK_EVERY_MS + RETRY_MS).apply();
                }
                changed();
                // Found one: go straight on to install it if nobody is using the TV.
                if (result.outcome == SelfUpdate.Outcome.AVAILABLE) tick(app, done);
                else finish(done);
            });
        } else {
            finish(done);
        }
    }

    private static boolean newer(String newest) {
        return newest != null && SelfUpdate.compare(newest, BuildConfig.VERSION_NAME) > 0;
    }

    private static boolean installsAlone(Context context, String version) {
        if (Build.VERSION.SDK_INT < 31 || !context.getPackageManager().canRequestPackageInstalls()) return false;
        SharedPreferences prefs = SelfUpdateRun.prefs(context);
        return !held(version, prefs.getString(SelfUpdateRun.HELD_VERSION, null),
                prefs.getLong(SelfUpdateRun.HELD_AT, 0), System.currentTimeMillis());
    }

    private static void finish(Runnable done) {
        if (done != null) done.run();
    }
}
