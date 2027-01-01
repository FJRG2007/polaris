package app.polaris.wear

import android.text.format.DateUtils
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import java.time.Instant
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine
import kotlinx.coroutines.delay
import org.json.JSONObject

/** Not added yet: say the server's address, then accept the code on the phone or computer. */
@Composable
fun PairScreen(done: () -> Unit) {
    val context = context()
    var code by remember { mutableStateOf("") }
    var address by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    DisposableEffect(attempt) {
        var stopped = false
        val origin = address
        if (origin.isNotEmpty()) {
            val main = context.mainExecutor
            background(context, {
                val opened = Api(origin, null).postJson("authorize", JSONObject().put("deviceName", "Wear OS watch"))
                main.execute { code = opened.getString("userCode") }
                Store.claim(context.applicationContext, origin, opened.getString("deviceCode"), opened.optLong("pollMs", 2000)) { stopped }
            }) { result ->
                if (stopped) return@background
                code = ""
                result.onSuccess {
                    if (it) {
                        done()
                    } else {
                        error = context.getString(R.string.pair_refused)
                    }
                }
                result.onFailure { error = it.sentence(context) }
            }
        }
        onDispose { stopped = true }
    }
    val say = rememberSay(stringResource(R.string.pair_address)) { said ->
        val origin = serverOrigin(said)
        if (origin == null) error = context.getString(R.string.error_address)
        else {
            error = null
            address = origin
            attempt++
        }
    }
    Screen {
        if (code.isNotEmpty()) {
            item { Line(stringResource(R.string.pair_enter)) }
            item { Line(code) }
            item { Line("$address/account/watch", faint = true) }
        } else {
            item { Line(stringResource(R.string.pair_intro)) }
            item { Action(stringResource(R.string.pair_address), primary = true) { say() } }
        }
        error?.let { item { Line(it, error = true) } }
    }
}

private fun stateText(state: String) = when (state) {
    "waiting" -> R.string.state_waiting
    "working" -> R.string.state_working
    "failed" -> R.string.state_failed
    else -> R.string.state_done
}

private fun ago(at: String): String = try {
    DateUtils.getRelativeTimeSpanString(Instant.parse(at).toEpochMilli()).toString()
} catch (unreadable: Exception) {
    ""
}

/** The agents, the ones waiting first. */
@Composable
fun HomeScreen(api: Api, openWaiting: Boolean, opened: () -> Unit, signOut: () -> Unit, go: (String) -> Unit) {
    val context = context()
    var home by remember { mutableStateOf<Home?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        val result = suspendCoroutine { done -> background(context, { readHome(api.get("home")) }) { done.resume(it) } }
        result.onSuccess { read ->
            home = read
            error = null
            Store.noteWaiting(context, read.waiting)
            WaitingTile.update(context)
            if (openWaiting) {
                opened()
                read.agents.firstOrNull { it.state == "waiting" }?.let { go("agent/${it.id}") }
            }
        }
        result.onFailure {
            error = it.sentence(context)
            if ((it as? ApiError)?.status == 401) signOut()
        }
    }
    Screen {
        error?.let { item { Line(it, error = true) } }
        item { Action(stringResource(R.string.home_talk), primary = true) { go("talk") } }
        item { Action(stringResource(R.string.home_new)) { go("new") } }
        val read = home
        if (read == null && error == null) item { Line(stringResource(R.string.loading), faint = true) }
        if (read != null && read.agents.isEmpty()) item { Line(stringResource(R.string.home_empty), faint = true) }
        read?.agents?.forEach { agent ->
            item {
                val second = listOf(context.getString(stateText(agent.state)), agent.project, ago(agent.at))
                    .filter { it.isNotEmpty() }
                    .joinToString(" · ")
                Action(agent.title, second, primary = agent.state == "waiting") { go("agent/${agent.id}") }
            }
        }
        item { Action(stringResource(R.string.home_usage)) { go("usage") } }
        item { Action(stringResource(R.string.home_sign_out)) { signOut() } }
    }
}

/** One agent: what it does, what it asks, what it said, and the answers. */
@Composable
fun AgentScreen(api: Api, id: String, signOut: () -> Unit) {
    val context = context()
    var detail by remember { mutableStateOf<Detail?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var stopping by remember { mutableStateOf(false) }
    var round by remember { mutableIntStateOf(0) }
    // Read again while it is on screen; a wrist is looked at for seconds, not minutes.
    LaunchedEffect(round) {
        while (true) {
            val result = suspendCoroutine { done -> background(context, { readDetail(api.get("agents/$id")) }) { done.resume(it) } }
            result.onSuccess { detail = it }
            result.onFailure {
                error = it.sentence(context)
                if ((it as? ApiError)?.status == 401) signOut()
            }
            delay(5000)
        }
    }
    fun send(action: String, body: JSONObject) {
        busy = true
        background(context, { api.post("agents/$id/$action", body) }) { result ->
            busy = false
            error = result.exceptionOrNull()?.sentence(context)
            round++
        }
    }
    val say = rememberSay(stringResource(R.string.agent_reply)) { send("reply", JSONObject().put("text", it)) }
    val quick = listOf(R.string.reply_yes, R.string.reply_continue, R.string.reply_no).map { stringResource(it) }
    Screen {
        val read = detail
        if (read == null) {
            if (error == null) item { Line(stringResource(R.string.loading), faint = true) }
        } else {
            item { Line(read.title) }
            if (read.doing.isNotEmpty()) item { Line(read.doing, faint = true) }
            read.question?.let { question ->
                item { Line(question.text) }
                fun decide(choice: String, option: String? = null) = send(
                    "decision",
                    JSONObject().put("requestId", question.requestId).put("choice", choice).apply {
                        if (option != null) put("option", option)
                    }
                )
                if (question.kind == "permission") {
                    item { Action(stringResource(R.string.agent_allow), primary = true, enabled = !busy) { decide("allow") } }
                    item { Action(stringResource(R.string.agent_deny), enabled = !busy) { decide("deny") } }
                } else {
                    question.options.forEach { option ->
                        item { Action(option, enabled = !busy) { decide("allow", option) } }
                    }
                }
            }
            if (read.answer.isNotEmpty()) item { Line(read.answer) }
            if (read.canReply) {
                item { Action(stringResource(R.string.agent_reply), primary = true, enabled = !busy) { say() } }
                quick.forEach { words ->
                    item { Action(words, enabled = !busy) { send("reply", JSONObject().put("text", words)) } }
                }
            }
            if (read.canStop) {
                item {
                    // Twice, so a brush of the wrist stops nothing.
                    Action(stringResource(if (stopping) R.string.agent_stop_ask else R.string.agent_stop), enabled = !busy) {
                        if (stopping) send("stop", JSONObject())
                        stopping = !stopping
                    }
                }
            }
        }
        error?.let { item { Line(it, error = true) } }
    }
}

/** A new task, said out loud, in a recent project. */
@Composable
fun NewTaskScreen(api: Api, done: () -> Unit) {
    val context = context()
    var home by remember { mutableStateOf<Home?>(null) }
    var project by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        background(context, { readHome(api.get("home")) }) { result ->
            result.onSuccess { home = it }
            result.onFailure { error = it.sentence(context) }
        }
    }
    val say = rememberSay(stringResource(R.string.new_prompt)) { text ->
        val body = JSONObject().put("project", project ?: JSONObject.NULL).put("text", text)
        background(context, { api.post("start", body) }) { result ->
            result.onSuccess { done() }
            result.onFailure { error = it.sentence(context) }
        }
    }
    Screen {
        item { Line(stringResource(R.string.new_prompt), faint = true) }
        val read = home
        if (read != null && read.agents.isEmpty()) item { Line(stringResource(R.string.new_none)) }
        read?.projects?.forEach { entry ->
            item {
                Action(entry.name) {
                    project = entry.id
                    say()
                }
            }
        }
        if (read != null && read.agents.isNotEmpty()) {
            item {
                Action(stringResource(R.string.new_no_project)) {
                    project = null
                    say()
                }
            }
        }
        error?.let { item { Line(it, error = true) } }
    }
}

/** What is left on each plan, the figures the Usage screen shows. */
@Composable
fun UsageScreen(api: Api) {
    val context = context()
    var accounts by remember { mutableStateOf<List<Account>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        background(context, { readUsage(api.get("usage")) }) { result ->
            result.onSuccess { accounts = it }
            result.onFailure { error = it.sentence(context) }
        }
    }
    Screen {
        val read = accounts
        if (read == null && error == null) item { Line(stringResource(R.string.loading), faint = true) }
        if (read != null && read.isEmpty()) item { Line(stringResource(R.string.usage_none), faint = true) }
        read?.forEach { account ->
            item { Line(account.name) }
            account.windows.forEach { window ->
                item {
                    val name = window.label ?: when (window.kind) {
                        "session" -> context.getString(R.string.usage_session)
                        "weekly" -> context.getString(R.string.usage_weekly)
                        "monthly" -> context.getString(R.string.usage_monthly)
                        else -> window.kind
                    }
                    val left = percentLeft(window.used)
                    Line(if (left == null) name else "$name: " + context.getString(R.string.usage_left, left), faint = true)
                }
            }
        }
        error?.let { item { Line(it, error = true) } }
    }
}
