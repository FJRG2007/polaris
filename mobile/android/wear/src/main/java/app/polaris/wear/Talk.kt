package app.polaris.wear

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Build
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject

/** Talking with Polar: record, hear it as text, the answer written and said sentence by sentence. */
class Talk(private val context: Context, private val api: Api) {
    enum class Phase(val label: Int) {
        IDLE(R.string.talk_idle),
        LISTENING(R.string.talk_listening),
        THINKING(R.string.talk_thinking),
        SPEAKING(R.string.talk_speaking)
    }

    var phase by mutableStateOf(Phase.IDLE)
    var muted by mutableStateOf(false)
    var answer by mutableStateOf("")
    var error by mutableStateOf<String?>(null)

    private val turns = mutableListOf<Pair<String, String>>()
    private val file = File(context.cacheDir, "talk.m4a")
    private var recorder: MediaRecorder? = null
    private var startedAt = 0L

    @Volatile private var player: MediaPlayer? = null

    @Volatile private var playing: CountDownLatch? = null

    @Volatile private var turn = 0
    private val voice = TextToSpeech(context.applicationContext) {}

    fun listen() {
        if (muted) return
        stop()
        error = null
        try {
            @Suppress("DEPRECATION")
            val next = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else MediaRecorder()
            next.setAudioSource(MediaRecorder.AudioSource.MIC)
            next.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            next.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            next.setAudioSamplingRate(16000)
            // Bounded, so a recording left running never grows past what one turn may send.
            next.setMaxDuration(60_000)
            next.setOutputFile(file.absolutePath)
            next.prepare()
            next.start()
            recorder = next
            startedAt = System.currentTimeMillis()
            phase = Phase.LISTENING
        } catch (failed: Exception) {
            error = context.getString(R.string.talk_no_mic)
        }
    }

    private fun release() {
        recorder?.let {
            runCatching { it.stop() }
            it.release()
        }
        recorder = null
    }

    fun send() {
        if (phase != Phase.LISTENING) return
        val length = System.currentTimeMillis() - startedAt
        release()
        phase = Phase.THINKING
        answer = ""
        val mine = ++turn
        val main = context.mainExecutor
        background(context, {
            val recording = file.readBytes()
            file.delete()
            val said = api.hear(recording, length)
            if (said.isNotEmpty() && mine == turn) {
                turns.add("user" to said)
                val reply = StringBuilder()
                api.talk(turns.takeLast(19)) { sentence ->
                    if (mine != turn) return@talk
                    reply.append(if (reply.isEmpty()) "" else " ").append(sentence)
                    val shown = reply.toString()
                    main.execute {
                        answer = shown
                        if (!muted) phase = Phase.SPEAKING
                    }
                    if (!muted) say(sentence)
                }
                turns.add("assistant" to reply.toString())
            }
        }) { result ->
            if (mine != turn) return@background
            error = result.exceptionOrNull()?.sentence(context)
            phase = Phase.IDLE
        }
    }

    /** Blocks the worker until the sentence has been said. */
    private fun say(sentence: String) {
        val done = CountDownLatch(1)
        playing = done
        try {
            val audio = api.post("say", JSONObject().put("text", sentence.take(900)))
            val out = File(context.cacheDir, "said.audio")
            out.writeBytes(audio)
            val next = MediaPlayer()
            next.setDataSource(out.absolutePath)
            next.setOnCompletionListener { done.countDown() }
            next.prepare()
            player = next
            next.start()
        } catch (unavailable: Exception) {
            // No key here can say it: the watch's own voice.
            voice.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String?) {}

                override fun onDone(id: String?) = done.countDown()

                @Deprecated("Deprecated in Java")
                override fun onError(id: String?) = done.countDown()
            })
            if (voice.speak(sentence, TextToSpeech.QUEUE_FLUSH, null, "said") != TextToSpeech.SUCCESS) done.countDown()
        }
        done.await(60, TimeUnit.SECONDS)
        player?.release()
        player = null
    }

    private fun quiet() {
        runCatching { player?.stop() }
        voice.stop()
        playing?.countDown()
    }

    fun toggleMute() {
        muted = !muted
        if (!muted) return
        quiet()
        release()
        if (phase == Phase.LISTENING || phase == Phase.SPEAKING) phase = Phase.IDLE
    }

    fun stop() {
        turn++
        quiet()
        release()
        phase = Phase.IDLE
    }

    fun close() {
        stop()
        voice.shutdown()
        file.delete()
    }
}

@Composable
fun TalkScreen(api: Api, end: () -> Unit) {
    val context = context()
    val talk = remember { Talk(context, api) }
    DisposableEffect(Unit) {
        val window = (context as? ComponentActivity)?.window
        window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        onDispose {
            window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            talk.close()
        }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) talk.listen() else talk.error = context.getString(R.string.talk_no_mic)
    }
    Screen {
        item { Line(stringResource(if (talk.muted) R.string.talk_muted else talk.phase.label), faint = true) }
        item {
            val listening = talk.phase == Talk.Phase.LISTENING
            Action(
                stringResource(if (listening) R.string.talk_send else R.string.talk_start),
                primary = true,
                enabled = !talk.muted
            ) {
                when {
                    listening -> talk.send()
                    context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED ->
                        talk.listen()
                    else -> permission.launch(Manifest.permission.RECORD_AUDIO)
                }
            }
        }
        if (talk.answer.isNotEmpty()) item { Line(talk.answer) }
        talk.error?.let { item { Line(it, error = true) } }
        item { Action(stringResource(if (talk.muted) R.string.talk_unmute else R.string.talk_mute)) { talk.toggleMute() } }
        item { Action(stringResource(R.string.talk_end)) { end() } }
    }
}
