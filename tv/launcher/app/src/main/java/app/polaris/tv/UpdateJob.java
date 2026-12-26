package app.polaris.tv;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** The periodic look for a newer build, also while another app is in front ({@link AutoUpdate}). */
public final class UpdateJob extends JobService {

    @Override
    public boolean onStartJob(JobParameters params) {
        AutoUpdate.tick(this, () -> jobFinished(params, false));
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return false;
    }
}
