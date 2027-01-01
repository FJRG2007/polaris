/**
 * A refusal from Places, in the reader's language.
 *
 * The services under `lib` refuse in English - a `HomeError`, a driver's or an
 * integration's own error - because the same sentences land in the log, in a
 * device's history and on an account that stopped answering, where nobody is
 * reading in a language. The screen is where somebody is, so the action that
 * catches one, and the screen that shows one stored earlier, hand it through
 * here: the sentences Places writes itself come back from the catalog, and
 * anything else - a camera's, a hub's or a cloud's own words - passes through as
 * it came.
 *
 * Pure and catalog-only, so an action and a screen use it alike.
 * `test/home/places-refusal-text.test.ts` holds every sentence thrown under
 * `lib` to having an entry.
 */

import type { PlacesTranslator } from "./i18n";
import { englishPlaces, type PlacesKey } from "../../messages";
import { philipsWhereInWords } from "./integrations/philips-regions";
import { DEVICE_ACTION_VERBS, DEVICE_KIND_LABELS } from "./device-kinds";
import {
    PHILIPS_GARBLED,
    PHILIPS_LOCAL_OFF,
    PHILIPS_QUIET,
    PHILIPS_REFUSED
} from "./integrations/philips-sentences";

/** Sentences with nothing to fill in, by their English. */
const EXACT: ReadonlyMap<string, PlacesKey> = new Map<string, PlacesKey>([
    ["Home is not set up yet", "refusals.notSetUp"],
    ["You do not have access to that", "refusals.noAccess"],
    ["Your access limit does not allow that here", "refusals.limited"],
    [
        "This can only be used near the place. Allow your location to go on",
        "refusals.nearbyUnasked"
    ],
    ["This can only be used near the place, and you are not there", "refusals.nearbyFar"],
    ["This link does not open anything right now", "refusals.linkClosed"],
    ["Too many presses. Wait a minute and try again", "refusals.linkTooMany"],
    ["This link does not allow that", "refusals.linkNotThat"],
    [
        "Your location is not precise enough to tell whether you are near the place",
        "refusals.nearbyVague"
    ],
    [
        "The place has no location yet, so this cannot check you are near it",
        "refusals.nearbyUnplaced"
    ],
    ["Give it a name", "refusals.giveName"],
    ["Enter the speaker's address.", "refusals.speakerAddress"],
    ["The speaker did not answer on the network.", "refusals.speakerQuiet"],
    ["A speaker cannot be told to do that.", "refusals.speakerCannot"],
    ["This speaker cannot be switched on or off over the network.", "refusals.speakerPower"],
    ["Between 1 and 99", "refusals.batteryLine"],
    ["Choose what it should tell you about", "refusals.chooseKinds"],
    ["Choose who to tell", "refusals.chooseWho"],
    ["Alert not found", "refusals.alertGone"],
    ["Camera not found", "refusals.cameraGone"],
    ["That is not a stretch of time", "refusals.badStretch"],
    ["That is too long a stretch", "refusals.longStretch"],
    ["UPS not found", "refusals.upsGone"],
    ["NAS not found", "refusals.nasGone"],
    ["That device is no longer connected", "refusals.deviceDisconnected"],
    ["The camera would not take the password Polaris has for it", "refusals.tapoPassword"],
    ["The camera has paused sign-ins for a while. Try again later", "refusals.tapoLocked"],
    ["Could not reach the camera", "refusals.tapoUnreachable"],
    ["The camera would not do that", "refusals.tapoRefused"],
    ["This camera does not offer that", "refusals.tapoNotOffered"],
    ["Somebody else is talking through this camera", "refusals.talkElsewhere"],
    ["Your talk through this camera is already starting", "refusals.talkStarting"],
    ["This talk has ended", "refusals.talkEnded"],
    ["This camera cannot play a voice from Polaris", "refusals.talkCannot"],
    ["This camera is switched off", "refusals.cameraOff"],
    ["This camera is private", "refusals.cameraPrivate"],
    ["The camera relay is still starting", "refusals.relayStarting"],
    ["The Matter bridge was installed but is not answering yet", "refusals.matterBridgeSilent"],
    ["The Matter bridge is still starting", "refusals.matterBridgeStarting"],
    ["Type the pairing code the device shows", "refusals.matterDeviceMissing"],
    ["That pairing code is not one a Matter device gives", "refusals.matterDeviceInvalid"],
    [
        "The device refused that pairing code. Share it again from its app",
        "refusals.matterDeviceRefused"
    ],
    [
        "That device needs a Thread border router on this network and none answered. Set one up, then add the device again",
        "refusals.matterDeviceThread"
    ],
    [
        "The device did not answer. If it is a Thread device, a Thread border router has to be on this network. Share its code again and add it within a few minutes",
        "refusals.matterDeviceNoAnswer"
    ],
    [
        "The device could not prove it is a certified Matter device",
        "refusals.matterDeviceNotCertified"
    ],
    [
        "The device could not be added. Share its code again from its app and try once more",
        "refusals.matterDeviceAddFailed"
    ],
    [
        "This Matter device was never added. Remove it and add it with its pairing code.",
        "refusals.matterDeviceNeverAdded"
    ],
    [
        "The Matter bridge is not running. Remove this device and add it again.",
        "refusals.matterBridgeGone"
    ],
    ["The Matter bridge did not answer for this device", "refusals.matterBridgeNoDevice"],
    ["The Matter bridge did not answer", "refusals.matterBridgeNoAnswer"],
    ["The device did not answer", "refusals.writeNoAnswer"],
    ["Too many commands are waiting for that device", "refusals.writeQueueFull"],
    ["The device did not take that", "refusals.matterDeviceNoTake"],
    ["A Matter remote cannot be told to do that", "refusals.matterRemoteNoAct"],
    ["A Matter device cannot be told to do that", "refusals.matterDeviceNoAct"],
    ["Type the pairing code the camera's app shared", "refusals.matterCodeMissing"],
    ["This Matter camera has not been added yet", "refusals.matterNotAdded"],
    ["That pairing code is not one a Matter camera gives", "refusals.matterCodeInvalid"],
    [
        "The camera refused that pairing code. Share it again from the camera's app",
        "refusals.matterCodeRefused"
    ],
    [
        "The camera did not answer. Share it again from its app and add it within a few minutes",
        "refusals.matterNoAnswer"
    ],
    ["The camera could not prove it is a certified Matter device", "refusals.matterNotCertified"],
    [
        "That pairing code belongs to a Matter device that is not a camera",
        "refusals.matterNotCamera"
    ],
    [
        "The camera could not be added. Share it again from its app and try once more",
        "refusals.matterAddFailed"
    ],
    ["The camera relay is not answering", "refusals.relayNotAnswering"],
    ["The camera relay would not take a voice", "refusals.relayNoVoice"],
    [
        "The camera relay is updating so it can carry your voice. Try again in a minute",
        "refusals.relayUpdating"
    ],
    [
        "The camera relay is out of date. Update Polaris in Settings to talk through cameras",
        "refusals.relayOld"
    ],
    ["The camera would not play a voice", "refusals.talkNotPlayed"],
    ["An area on this camera is already called that.", "refusals.areaTaken"],
    ["Area not found", "refusals.areaGone"],
    [
        "That connection was made by a version of Polaris that is no longer here",
        "refusals.oldConnection"
    ],
    ["That connection is not here", "refusals.connectionGone"],
    ["Polaris cannot connect that yet", "refusals.cannotConnect"],
    ["That device is not here", "refusals.deviceGone"],
    ["That connection is missing the broker's address", "refusals.noBroker"],
    ["That device cannot be told to do that", "refusals.deviceCannot"],
    ["A Nuki device cannot be told to do that", "refusals.nukiCannot"],
    ["That connection is missing its token", "refusals.noToken"],
    ["That connection is missing its keys", "refusals.noKeys"],
    ["A Tuya device cannot be told to do that", "refusals.tuyaCannot"],
    ["The Dynalite gateway stopped answering.", "refusals.dynetQuiet"],
    ["The device did not answer.", "refusals.hueQuiet"],
    ["LG ThinQ could not be reached.", "refusals.thinqNotReached"],
    ["The Matter bridge is not passing changes on", "refusals.matterBridgeMute"],
    ["The relay did not answer.", "refusals.relayQuiet2"],
    [
        "The camera accepted the connection and sent no video. The commonest cause by far is the password: on a Tapo it is the one for your TP-Link account, not one set on the camera. After that, Third-Party Compatibility being off in the Tapo app under Me > Third-Party Services - and on a battery model, the camera going back to sleep.",
        "refusals.relayNoVideo"
    ],
    [
        "The camera refused the password. It is the one for your TP-Link account - the one you sign into the Tapo app with - and not one set on the camera. If that is what you typed, check Third-Party Compatibility is on in the Tapo app, under Me > Third-Party Services.",
        "refusals.relayPassword"
    ],
    [
        "The camera refused the connection outright. Its account may not be allowed to stream, or another app is holding the one connection it gives.",
        "refusals.relayRefusedOutright"
    ],
    [
        "The camera has no stream at that address. If it is a make with a stream path, the path is wrong; if it is one that picks by quality, it may publish only its full-size stream.",
        "refusals.relayNoStream"
    ],
    [
        "The camera stopped answering partway through. On a battery model that is it going back to sleep; otherwise it is the network between here and it.",
        "refusals.relayStopped"
    ],
    [
        "The camera is sending something the relay cannot read. That is usually a codec this relay does not carry yet.",
        "refusals.relayCodec"
    ],
    ["Where is the camera?", "refusals.schemaWhere"],
    ["Just the address: no slashes, spaces or credentials", "refusals.schemaAddress"],
    ["Choose where this camera is reached from", "refusals.schemaReach"],
    ["Choose where detection should run", "refusals.schemaRunsOn"],
    ["Give the area a name", "refusals.schemaAreaName"],
    ["An area needs at least three corners", "refusals.schemaCorners"],
    ["That is more corners than an area needs", "refusals.schemaTooManyCorners"],
    ["Unknown place", "refusals.schemaPlace"],
    ["Unknown camera", "refusals.schemaCamera"],
    ["Unknown person", "refusals.schemaPerson"],
    ["Write it as 192.168.1.0/24", "refusals.schemaSubnet"],
    ["Pick how to connect it", "refusals.schemaConnect"],
    ["Event not found", "refusals.eventGone"],
    ["Give them a name", "refusals.giveThemName"],
    ["Not found", "refusals.notFound"],
    ["Face recognition is not set up yet", "refusals.noFaces"],
    ["The recognizer would not take that photograph", "refusals.photoRefused"],
    ["The recognizer would not forget them, so nothing was removed", "refusals.forgetRefused"],
    ["Place not found", "refusals.placeGone"],
    ["That is not a place on the Earth", "refusals.notOnEarth"],
    ["Room not found", "refusals.roomGone"],
    ["That room is at another place", "refusals.roomElsewhere"],
    ["Floor not found", "refusals.floorGone"],
    ["That floor is at another place", "refusals.floorElsewhere"],
    ["Label not found", "refusals.labelGone"],
    ["A label with that name is already here", "refusals.labelTaken"],
    ["Light group not found", "refusals.lightGroupGone"],
    ["Choose lights at this place", "refusals.chooseLights"],
    ["Choose at least one light", "refusals.chooseOneLight"],
    ["This group has no lights yet", "refusals.groupEmpty"],
    ["None of the lights could do that", "refusals.groupNone"],
    ["Choose another device to replace", "refusals.replaceSelf"],
    ["A device can only replace one of the same kind", "refusals.replaceKind"],
    ["Those devices are at different places", "refusals.replacePlaces"],
    ["This place has all the labels it can", "refusals.labelsFull"],
    ["That label is at another place", "refusals.labelElsewhere"],
    ["Camera set not found", "refusals.setGone"],
    ["That panel is not here", "refusals.panelGone"],
    ["A place holds up to 20 panels", "refusals.panelsFull"],
    ["A card on that panel is not at this place", "refusals.panelElsewhere"],
    ["Give the panel a name", "refusals.panelName"],
    ["That name is too long", "refusals.panelNameLong"],
    ["A panel holds up to 48 cards", "refusals.panelCards"],
    ["Two cards on that panel are the same card", "refusals.panelSame"],
    ["Two cards on that panel overlap", "refusals.panelOverlap"],
    ["A card runs past the panel's edge", "refusals.panelEdge"],
    ["That card is smaller than it can be drawn", "refusals.panelSmall"],
    ["A camera in that set is not at this place", "refusals.setElsewhere"],
    ["Pick at least one camera", "refusals.pickCamera"],
    ["That is more cameras than a set can hold", "refusals.setTooBig"],
    ["Keep the name under 60 characters", "refusals.setNameLong"],
    ["A floor with that name is already here", "refusals.floorTaken"],
    ["That automation is not here", "refusals.automationGone"],
    ["That automation was saved by a newer Polaris", "refusals.automationNewer"],
    ["That automation names something that is not here", "refusals.automationNames"],
    ["Move or remove its cameras first", "refusals.moveCameras"],
    ["There has to be somewhere for cameras to be", "refusals.lastPlace"],
    ["This camera does not move", "refusals.noPtz"],
    ["This camera has its own privacy mode", "refusals.ownPrivacy"],
    ["The camera does not have that position", "refusals.noPosition"],
    ["The camera would not save that position", "refusals.presetRefused"],
    ["The camera did not take that move in time and was told to stop", "refusals.ptzLate"],
    ["Could not reach the camera to move it", "refusals.ptzUnreachable"],
    ["Home is not installed", "refusals.notInstalled"],
    ["The recognizer was installed but cannot be found", "refusals.recognizerMissing"],
    ["Write the address as http://192.168.1.20:8000", "refusals.recognizerAddress"],
    ["Clip not found", "refusals.clipGone"],
    ["The camera relay was installed but is not answering yet", "refusals.relayQuiet"],
    [
        "The local broker was installed but has no address on this network yet",
        "refusals.brokerQuiet"
    ],
    ["Only a Nuki account can be linked locally", "refusals.notNuki"],
    ["This Nuki account has no local link", "refusals.noLocalLink"],
    ["The relay would not accept that camera", "refusals.relayRefused"],
    ["That camera is not shared with you", "refusals.cameraNotShared"],
    ["You cannot operate that from here", "refusals.cannotOperate"],
    ["That device is not shared with you", "refusals.deviceNotShared"],
    ["That server is not connected", "refusals.serverNotConnected"],
    ["That did not work. Nothing was changed.", "refusals.failed"],
    ["That device is no longer announcing itself on the broker", "refusals.deviceSilent"],
    ["That device published no way to work it", "refusals.noCommand"],
    ["The broker refused those credentials.", "refusals.brokerCredentials"],
    ["That address could not be found on this network.", "refusals.addressUnknown"],
    ["Nothing answered on that address and port.", "refusals.nothingAnswered"],
    ["Home Assistant would not send its changes to Polaris.", "refusals.haNoChanges"],
    ["Home Assistant closed the connection.", "refusals.haClosed"],
    ["The device would not keep a connection open.", "refusals.noKeepOpen"],
    ["The broker could not be reached.", "refusals.brokerUnreachable"],
    ["The broker would not let Polaris read that.", "refusals.brokerRead"],
    ["The broker would not take that command.", "refusals.brokerCommand"],
    ["Nuki could not be reached. Try again in a moment.", "refusals.nukiUnreachable"],
    ["Nuki refused the token. It may have been revoked.", "refusals.nukiToken"],
    ["Nuki is answering too many requests at once. Try again in a minute.", "refusals.nukiRate"],
    ["Nuki answered with something unexpected.", "refusals.nukiOdd"],
    ["Tuya could not be reached. Try again in a moment.", "refusals.tuyaUnreachable"],
    ["Tuya answered with something unexpected.", "refusals.tuyaOdd"],
    ["That connection is missing its email or password", "refusals.mideaMissing"],
    [
        "MSmartHome gave no key for this dehumidifier. Sync again in a minute.",
        "refusals.mideaNoKey"
    ],
    ["This dehumidifier has no such mode.", "refusals.mideaNoMode"],
    ["This dehumidifier has no such fan speed.", "refusals.mideaNoSpeed"],
    ["A dehumidifier cannot do that.", "refusals.mideaCannot"],
    [
        "That MSmartHome account has no dehumidifier. Add it in the MSmartHome app first, then connect again.",
        "refusals.mideaNone"
    ],
    ["That dehumidifier is no longer on the MSmartHome account.", "refusals.mideaGone"],
    ["MSmartHome refused that email or password.", "refusals.mideaCloudPassword"],
    ["MSmartHome ended the sign-in. Sign in again.", "refusals.mideaCloudEnded"],
    [
        "MSmartHome locked the account for about five minutes after too many tries. Polaris waits that out before it signs in again.",
        "refusals.mideaCloudLocked"
    ],
    [
        "Too many phones and apps are signed in to that MSmartHome account. Sign out of one and try again.",
        "refusals.mideaCloudCrowded"
    ],
    ["That appliance belongs to another MSmartHome account.", "refusals.mideaCloudOtherAccount"],
    ["MSmartHome could not be reached. Try again in a moment.", "refusals.mideaCloudUnreachable"],
    ["Gree's cloud could not be reached.", "refusals.greeCloudUnreachable"],
    [
        "Gree did not accept that sign-in. Check the email, password and region of your Gree+ account.",
        "refusals.greeCloudSignIn"
    ],
    ["MSmartHome does not know that email.", "refusals.mideaCloudUnknownEmail"],
    [
        "MSmartHome did not finish the sign-in. Try again in a moment.",
        "refusals.mideaCloudUnfinished"
    ],
    [
        "Tuya refused the keys. They may have been revoked, or the project may not cover these devices.",
        "refusals.tuyaKeys"
    ],
    ["Tuya refused the request.", "refusals.tuyaRefused"],
    [
        "Tuya ended the developer project's IoT Core trial, so its cloud refuses every command. Devices Polaris reaches on this network keep working. Switch to the Smart Life app sign-in to stop depending on that trial: it needs no developer project, and every device keeps its name, room and automations.",
        "refusals.tuyaLapsed"
    ],
    // The same refusal while it sent the reader to extend the trial
    // (`TUYA_LAPSED_EXTEND`).
    [
        "Tuya stopped the cloud project's IoT Core subscription, so it refuses every command. Extend it in the Tuya developer platform under Cloud, Cloud Services, IoT Core, My Subscriptions, Extend Trial Period, and Polaris picks it up once Tuya approves it. The free trial is limited, so it has to be extended again each time it ends - or connect the Smart Life app instead, which needs no subscription.",
        "refusals.tuyaLapsed"
    ],
    // The same refusal as it was worded before (`TUYA_LAPSED_BEFORE`), still
    // stored on an account that lapsed under it until its next check.
    [
        "Tuya stopped the cloud project's IoT Core subscription, so it refuses every command. Extend it in the Tuya developer platform under Cloud, Cloud Services, IoT Core, My Subscriptions, Extend Trial Period (the trial lasts about six months, so this comes back) - or connect the Smart Life app instead, which needs no subscription.",
        "refusals.tuyaLapsed"
    ],
    ["That connection is missing its sign-in", "refusals.noSignIn"],
    [
        "Tuya no longer accepts this sign-in. Scan a new code from the app.",
        "refusals.tuyaSignedOut"
    ],
    [
        "Tuya refused the User Code. Check it in the app under Me, Settings, Account and Security.",
        "refusals.tuyaUserCode"
    ],
    ["The device did not answer in time.", "refusals.deviceSlow"],
    [
        "The device's certificate is not one Polaris can trust, so nothing was sent to it.",
        "refusals.deviceCertificate"
    ],
    [
        "The device at that address is not the one Polaris was connected to. Connect it again.",
        "refusals.deviceSwapped"
    ],
    ["The device answered with far more than Polaris reads from one.", "refusals.deviceTooMuch"],
    ["The device could not be reached.", "refusals.deviceUnreachable"],
    ["That connection is missing the device's address", "refusals.noDeviceAddress"],
    ["The device answered with something unexpected.", "refusals.deviceOdd"],
    ["The device refused the request.", "refusals.deviceRefused"],
    [
        "The device would not accept that TP-Link account. Use the email and password you sign into the Tapo or Kasa app with.",
        "refusals.tplinkAccount"
    ],
    [
        "That TP-Link device is not a plug, a switch or a bulb, so there is nothing here to control.",
        "refusals.tplinkNothing"
    ],
    ["A TP-Link device cannot be told to do that", "refusals.tplinkCannot"],
    ["Write the address as 192.168.1.30, with no path", "refusals.addressNoPath"],
    [
        "Polaris does not connect to that address. Use the device's address on your network, such as 192.168.1.30.",
        "refusals.addressForbidden"
    ],
    ["That address answered, but not as a Shelly.", "refusals.shellyNot"],
    [
        "The Shelly refused the password. It is the one set in the Shelly app under the device's authentication settings.",
        "refusals.shellyPassword"
    ],
    ["This Shelly has a password. Add it to the connection.", "refusals.shellyNeedsPassword"],
    [
        "The Shelly is refusing requests for a while after too many wrong passwords.",
        "refusals.shellyThrottled"
    ],
    [
        "That Shelly has no relay or light to control. Blinds and meters are not something Polaris can operate yet.",
        "refusals.shellyNothing"
    ],
    ["A Shelly cannot be told to do that", "refusals.shellyCannot"],
    ["That Shelly light cannot be told to do that", "refusals.shellyLightCannot"],
    ["That device is no longer on this Shelly.", "refusals.shellyChannelGone"],
    [
        "The Hue bridge no longer accepts Polaris. Connect it again, pressing the button on the bridge first.",
        "refusals.hueKey"
    ],
    [
        "That address did not answer with a Hue bridge certificate. Check the address, and update the bridge in the Hue app if it is an old one.",
        "refusals.hueNotBridge"
    ],
    [
        "Press the link button on the Hue bridge, then select Connect within 30 seconds.",
        "refusals.huePress"
    ],
    ["The Hue bridge would not pair with Polaris.", "refusals.hueNoPair"],
    ["The Hue bridge is busy. Try again in a moment.", "refusals.hueBusy"],
    ["The Hue bridge refused the request.", "refusals.hueRefused"],
    ["A Hue light cannot be told to do that", "refusals.hueCannot"],
    ["Type a port number from 1 to 65535", "refusals.notPort"],
    ["List the area numbers to bring in", "refusals.dynaliteAreas"],
    ["A Dynalite area cannot be told to do that", "refusals.dynaliteCannot"],
    ["That device is not a Dynalite area.", "refusals.dynaliteNotArea"],
    ["That area is no longer on this connection.", "refusals.dynaliteAreaGone"],
    ["The Dynalite gateway did not answer in time.", "refusals.dynaliteSlow"],
    [
        "Nothing answered on that address and port. Check the gateway's address and that its port is 12345 unless it was changed.",
        "refusals.dynaliteSilent"
    ],
    ["That address did not answer as a DIRIGERA hub.", "refusals.dirigeraNot"],
    ["The DIRIGERA hub would not pair with Polaris.", "refusals.dirigeraNoPair"],
    [
        "The hub's action button was not pressed in time. Select Connect, then press the action button on the hub within a minute.",
        "refusals.dirigeraPress"
    ],
    [
        "The DIRIGERA hub no longer accepts Polaris. Connect it again and press the hub's button.",
        "refusals.dirigeraToken"
    ],
    ["The DIRIGERA hub refused the request.", "refusals.dirigeraRefused"],
    ["An IKEA device cannot be told to do that", "refusals.ikeaCannot"],
    ["Write the address as http://homeassistant.local:8123, with no path", "refusals.haAddress"],
    [
        "Home Assistant refused the token. Make a new long-lived access token on your Home Assistant profile page.",
        "refusals.haToken"
    ],
    ["That address answered, but not as Home Assistant.", "refusals.haNot"],
    ["Home Assistant is restarting. Try again in a moment.", "refusals.haRestarting"],
    ["Home Assistant would not do that. The device may not support it.", "refusals.haUnsupported"],
    ["Home Assistant refused the request.", "refusals.haRefused"],
    [
        "Home Assistant has no switches, lights, locks or sensors for Polaris to show.",
        "refusals.haNothing"
    ],
    [
        "SwitchBot refused the token and secret. They may have been reset in the app, or today's allowance of requests is used up.",
        "refusals.switchbotKeys"
    ],
    ["SwitchBot could not be reached. Try again in a moment.", "refusals.switchbotUnreachable"],
    [
        "SwitchBot is answering too many requests at once. Try again in a minute.",
        "refusals.switchbotRate"
    ],
    ["SwitchBot answered with something unexpected.", "refusals.switchbotOdd"],
    ["The device is not answering SwitchBot right now.", "refusals.switchbotOffline"],
    ["SwitchBot refused the request.", "refusals.switchbotRefused"],
    ["A SwitchBot device cannot be told to do that", "refusals.switchbotCannot"],
    [
        "LG ThinQ does not serve that country. Pick the country your LG account was made in.",
        "refusals.thinqCountry"
    ],
    [
        "LG says the token's account is not in the country picked. Pick the country your LG account was made in, which can differ from where you are now, and connect again.",
        "refusals.thinqCountryMismatch"
    ],
    [
        "LG refused the access token. It may have expired or been deleted. Make a new one and connect again.",
        "refusals.thinqToken"
    ],
    [
        "The access token is missing a permission Polaris needs. Make a new one with every permission checked.",
        "refusals.thinqScope"
    ],
    [
        "The access token is not allowed to control devices. Make a new one with device control checked.",
        "refusals.thinqControl"
    ],
    [
        "LG needs you to accept its terms in the LG ThinQ app before Polaris can connect.",
        "refusals.thinqTerms"
    ],
    [
        "LG is limiting requests from this account. Try again in a few minutes.",
        "refusals.thinqRate"
    ],
    ["The appliance is not connected to LG ThinQ right now.", "refusals.thinqOffline"],
    ["LG ThinQ no longer lists that appliance.", "refusals.thinqGone"],
    [
        "Remote control is switched off on the appliance. Turn it on at the appliance, then try again.",
        "refusals.thinqRemoteOff"
    ],
    ["The appliance cannot do that in the state it is in now.", "refusals.thinqState"],
    ["The appliance is reporting an error. Check it, then try again.", "refusals.thinqError"],
    ["The appliance is switched off. Switch it on first.", "refusals.thinqPowerOff"],
    ["The appliance cannot do that in the mode it is in now.", "refusals.thinqMode"],
    ["LG ThinQ is busy. Try again in a moment.", "refusals.thinqBusy"],
    ["LG ThinQ refused the request.", "refusals.thinqRefused"],
    ["LG ThinQ could not be reached. Try again in a moment.", "refusals.thinqUnreachable"],
    ["LG ThinQ answered with something unexpected.", "refusals.thinqOdd"],
    ["An LG appliance cannot be told to do that", "refusals.thinqCannot"],
    ["That value is not one this device accepts", "refusals.profileValue"],
    ["Say what to set it to", "refusals.climateNoSetting"],
    ["That device has not said what it can be set to yet", "refusals.climateUnknown"],
    ["That mode is not one this device has", "refusals.climateMode"],
    ["That temperature is not one this device accepts", "refusals.climateTemperature"],
    ["That fan speed is not one this device has", "refusals.climateFan"],
    ["That wind direction is not one this device has", "refusals.climateSwing"],
    ["That setting is not one this device has", "refusals.climateOption"],
    ["This device takes a range rather than one temperature", "refusals.climateRange"],
    ["That device does not humidify", "refusals.airNoHumidity"],
    ["That humidity is not one this device accepts", "refusals.airHumidity"],
    ["That light has not said what it can be set to yet", "refusals.lightUnknown"],
    ["That light does not dim", "refusals.lightNoDimming"],
    ["That light has no color temperature to change", "refusals.lightNoTemperature"],
    ["That color temperature is not one this light accepts", "refusals.lightTemperature"],
    ["That light has no color to change", "refusals.lightNoColor"],
    ["The air conditioner did not answer.", "refusals.greeQuiet"],
    ["The air conditioner refused that.", "refusals.greeRefused"],
    [
        "Polaris is not paired with these air conditioners any more. Connect them again.",
        "refusals.greeUnpaired"
    ],
    [
        "No Gree air conditioner answered at that address. Check it is switched on at the wall and on the same network as Polaris.",
        "refusals.greeNoneThere"
    ],
    [
        "No Gree air conditioner answered on this network. Type the unit's IP or MAC address instead: the Gree+ app shows its MAC.",
        "refusals.greeNoneFound"
    ],
    [
        "The air conditioner answered but would not pair. Switch it off at the wall for a minute and try again.",
        "refusals.greeNoPair"
    ],
    [PHILIPS_QUIET, "refusals.philipsQuiet"],
    [PHILIPS_LOCAL_OFF, "refusals.philipsLocalOff"],
    [PHILIPS_GARBLED, "refusals.philipsGarbled"],
    [PHILIPS_REFUSED, "refusals.philipsRefused"],
    ["Polaris has lost track of these air purifiers. Connect them again.", "refusals.philipsLost"],
    [
        "No Philips air purifier answered at that address. Check it is switched on and on the same network as Polaris.",
        "refusals.philipsNoneThere"
    ],
    [
        "No Philips air purifier answered on this network. Type the unit's IP or MAC address instead: your router lists both among its connected devices.",
        "refusals.philipsNoneFound"
    ],
    [
        "The air purifiers on this network said who they are but would not answer a read. Switch them off and on again and try once more.",
        "refusals.philipsNoRead"
    ],
    ["Philips' cloud could not be reached.", "refusals.philipsCloudUnreachable"],
    ["Philips' cloud answered in a way Polaris could not read.", "refusals.philipsCloudGarbled"],
    [
        "Philips no longer accepts this sign-in. Connect the account again.",
        "refusals.philipsCloudSignedOut"
    ],
    [
        "Philips did not send a code to that address. Check it is the one you sign in to the Air+ app with.",
        "refusals.philipsCloudNoCode"
    ],
    [
        "That address is not a finished Philips account yet. Sign in once in the Philips Air+ app, then try again.",
        "refusals.philipsCloudUnfinished"
    ],
    ["That code is not right or has expired. Ask for a new one.", "refusals.philipsCloudBadCode"],
    [
        "Philips did not accept the code. Check it, or ask for a new one.",
        "refusals.philipsCloudBadCode"
    ],
    ["The device did not answer through Philips' cloud.", "refusals.philipsCloudQuiet"],
    ["The device is busy. Try again in a moment.", "refusals.philipsCloudBusy"],
    [
        "Philips' cloud would not let Polaris reach this device. Connect the account again.",
        "refusals.philipsCloudLinkRefused"
    ],
    ["That device is not on this Philips account.", "refusals.philipsCloudNotOnAccount"],
    ["Enter the code from the email", "refusals.philipsCloudEnterCode"],
    [
        "Philips' fan and heater cloud refused the sign-in. Upload the Philips Air+ app again.",
        "refusals.airMattersRefused"
    ],
    [
        "That file is not an app file. Upload the Philips Air+ app as an .apk, .apkm or .xapk file.",
        "refusals.apkNotAnApp"
    ],
    [
        "Polaris could not find what it needs in that file. Upload the whole Philips Air+ app, not a split or language part of it.",
        "refusals.apkNoSecret"
    ],
    [
        "That file holds more than one candidate, so Polaris cannot tell which one Philips uses. Upload the Philips Air+ app itself.",
        "refusals.apkAmbiguous"
    ],
    ["That step took too long and has run out. Start connecting again.", "refusals.pairingRanOut"],
    ["Upload the Philips Air+ app file to go on", "refusals.uploadToGoOn"],
    ["Too many commands to PETKIT in a minute; try again shortly", "refusals.petkitTooMany"],
    ["PETKIT has no account with that email in that country", "refusals.petkitNoAccount"],
    ["That connection has no such setting", "refusals.noSuchSetting"],
    [
        "PETKIT signed Polaris out because this account signed in somewhere else",
        "refusals.petkitTakenOver"
    ],
    [
        "The PETKIT sign-in has ended and Polaris is not to take the session back",
        "refusals.petkitEndedWaiting"
    ],
    ["There is nothing running on it to pause or resume", "refusals.litterNothingRunning"],
    ["This box's deodorizer cannot be reset from here", "refusals.litterNoDeodorizerReset"],
    ["Choose the TV to connect.", "refusals.tvChoose"],
    ["Say which key to press or which app to open.", "refusals.tvSayKeyOrApp"],
    ["A TV cannot be told to do that.", "refusals.tvCannot"],
    ["This TV has not been paired yet.", "refusals.tvNotPairedYet"],
    ["This TV is not paired. Connect it again.", "refusals.tvNotPaired"],
    ["A TV is always on your own network.", "refusals.tvOwnNetwork"],
    ["The TV does not accept this connection any more. Pair it again.", "refusals.tvPairAgain"],
    ["The TV did not answer.", "refusals.tvNoAnswer"],
    [
        "The TV did not come on. On the TV, turn on the setting that keeps it on the network in standby (often called Network standby, Quick start or Wake on LAN; on a Roku TV, Fast TV start), then switch it on once with its own remote.",
        "refusals.tvStayedOff"
    ],
    ["That is not a Roku.", "refusals.tvNotRoku"],
    ["The TV did not say whether it is on.", "refusals.tvPowerUnknown"],
    ["This TV has no such key.", "refusals.tvNoKey"],
    ["This TV does not have that app.", "refusals.tvNoApp"],
    ["The TV did not open that app.", "refusals.tvAppNotOpened"],
    [
        "The TV did not start pairing. Check that it is on and on the same network (port 6467).",
        "refusals.tvNoPairing"
    ],
    ["Pairing ran out of time. Start again.", "refusals.tvPairingRanOut"],
    ["That code does not match the one on the TV.", "refusals.tvCodeMismatch"],
    ["The TV did not accept that code. Start again.", "refusals.tvCodeRefused"],
    ["That TV has not said which apps it has yet", "refusals.tvNoApps"],
    ["That TV does not have that app", "refusals.tvNotThatApp"],
    ["That TV has no such key", "refusals.tvNotThatKey"],
    ["That TV cannot be typed into", "refusals.tvNoTyping"],
    ["Update Polaris to type on a TV.", "refusals.tvUpdateToType"],
    ["Update Polaris to talk to a TV.", "refusals.tvUpdateToTalk"],
    [
        "This Roku refuses remote control. On the TV: Settings, System, Advanced system settings, Control by mobile apps, Network access.",
        "refusals.tvRokuRestricted"
    ],
    ["That device is not on this account", "refusals.notOnAccount"]
]);

/** The words `devices.actOnDevice` builds its refusal from, back to their ids. */
const KIND_BY_WORD = new Map(
    Object.entries(DEVICE_KIND_LABELS).map(([kind, label]) => [label.toLowerCase(), kind])
);
const ACTION_BY_VERB = new Map(
    Object.entries(DEVICE_ACTION_VERBS).map(([action, verb]) => [verb, action])
);

/** Sentences that carry values, by the shape of their English. `words` puts a
 *  value written in English - a country, a part of the world - back into the
 *  reader's language. */
const SHAPED: readonly {
    readonly pattern: RegExp;
    readonly key: PlacesKey;
    readonly params: readonly string[];
    readonly words?: (
        t: PlacesTranslator,
        values: Record<string, string>
    ) => Record<string, string>;
}[] = [
    { pattern: /^(.+) has to be connected again$/s, key: "refusals.reconnect", params: ["name"] },
    {
        // `reconnectAccount` in device-accounts.ts.
        pattern:
            /^That sign-in is already connected here as (.+)\. Remove one of the two first\.$/s,
        key: "refusals.signInTaken",
        params: ["name"]
    },
    {
        // `macNotFound` in driver-addresses.ts.
        pattern:
            /^Nothing on this network answers as ([0-9A-F:]{17})\. Check the device is switched on and on the same network as Polaris, or type its IP address instead\.$/,
        key: "refusals.macNotFound",
        params: ["mac"]
    },
    {
        pattern:
            /^Polaris found no device on this Philips account\. It asked Philips' servers for (.+) \((.+)\) and every other region it knows\. What it saw: (.+)\. Check that the device is in a Philips app under this same email\.( Philips' HomeID service failed on this account; if the device is in the HomeID app, remove it there and add it again\.)?$/s,
        key: "refusals.philipsCloudNothing",
        params: ["country", "area", "summary", "homeid"],
        words: (t, values) => ({
            ...values,
            ...philipsWhereInWords(t, englishPlaces, values.country ?? "", values.area ?? ""),
            homeid: values.homeid ? "yes" : "no"
        })
    },
    {
        // `nothingFoundSentence` in drivers/philips-cloud.ts.
        pattern:
            /^Polaris signed in to Philips as (.+?), and that account has no devices\. It asked Philips' servers for (.+) \((.+)\) and every other region it knows\. What it saw: (.+)\. Sign in with the same email you use in the Air\+ app\. Emails tried: (.+?)\.( Philips' HomeID service failed on this account; if the device is in the HomeID app, remove it there and add it again\.)?$/s,
        key: "refusals.philipsCloudEmpty",
        params: ["email", "country", "area", "summary", "emails", "homeid"],
        words: (t, values) => ({
            ...values,
            ...philipsWhereInWords(t, englishPlaces, values.country ?? "", values.area ?? ""),
            homeid: values.homeid ? "yes" : "no"
        })
    },
    {
        // `otherNetworkSentence` in drivers/philips-coap.ts.
        pattern:
            /^Nothing answered at ([0-9.]+), which is on a different network from Polaris \(([0-9./]+)\)\. Your router has to let the two networks reach each other, and a guest Wi-Fi usually does not\. Put the purifier on the same Wi-Fi as Polaris, or connect it with a Philips account instead\.$/,
        key: "refusals.philipsOtherNetwork",
        params: ["address", "network"]
    },
    {
        pattern:
            /^Philips did not send a code to that address\. Check it is the one you sign in to the Air\+ app with\. Philips said: (.+)\.$/s,
        key: "refusals.philipsCloudNoCodeSaid",
        params: ["said"]
    },
    {
        pattern:
            /^Philips did not accept the code\. Check it, or ask for a new one\. Philips said: (.+)\.$/s,
        key: "refusals.philipsCloudBadCodeSaid",
        params: ["said"]
    },
    {
        pattern: /^(.+) is set to be watched, not operated$/s,
        key: "refusals.watchOnly",
        params: ["name"]
    },
    {
        pattern: /^(.+) is not connected to anything$/s,
        key: "refusals.notConnected",
        params: ["name"]
    },
    {
        pattern: /^(.+) was not answering when it was last checked$/s,
        key: "refusals.notAnswering",
        params: ["name"]
    },
    {
        pattern:
            /^Nothing on that broker is announcing itself under "(.*)"\. Check that discovery is switched on in whatever publishes your devices, and that it uses this prefix\.$/s,
        key: "refusals.nothingUnderPrefix",
        params: ["prefix"]
    },
    {
        pattern:
            /^Nothing on that broker is publishing as a Nuki device under "(.*)"\. Check that MQTT is switched on in the Nuki app and pointed at this broker\.$/s,
        key: "refusals.noNukiUnderPrefix",
        params: ["prefix"]
    },
    {
        pattern: /^Nuki refused the request \(HTTP (\d+)\)\.$/,
        key: "refusals.nukiHttp",
        params: ["status"]
    },
    {
        pattern: /^Tuya refused the keys: (.+)\.$/s,
        key: "refusals.tuyaKeysBecause",
        params: ["detail"]
    },
    {
        pattern: /^Tuya refused the request: (.+)\.$/s,
        key: "refusals.tuyaRefusedBecause",
        params: ["detail"]
    },
    {
        pattern: /^Tuya refused the User Code: (.+)\.$/s,
        key: "refusals.tuyaUserCodeBecause",
        params: ["detail"]
    },
    {
        pattern: /^Type at most (\d+) addresses$/,
        key: "refusals.mideaTooManyAddresses",
        params: ["count"]
    },
    {
        pattern:
            /^The dehumidifier did not answer at (.+)\. Check it is switched on and on the same network as Polaris\.$/s,
        key: "refusals.mideaUnreachableAt",
        params: ["address"]
    },
    {
        pattern:
            /^(.+) shows as offline in the MSmartHome app\. Check it is plugged in and on Wi-Fi\.$/s,
        key: "refusals.mideaOffline",
        params: ["name"]
    },
    {
        pattern:
            /^(.+) did not answer the scan on this network\. Type its IP address in the connection: your router's list of devices shows it\.$/s,
        key: "refusals.mideaNotFound",
        params: ["name"]
    },
    {
        pattern:
            /^The dehumidifier at (.+) refused the key MSmartHome gave for it\. Remove it from the MSmartHome app, add it again, and sync\.$/s,
        key: "refusals.mideaKeyRefused",
        params: ["address"]
    },
    {
        pattern: /^A dehumidifier takes (\d+) to (\d+)% humidity\.$/,
        key: "refusals.mideaHumidityRange",
        params: ["min", "max"]
    },
    {
        pattern: /^MSmartHome answered with error (-?\d+|NaN)( \(.+\))?\.$/s,
        key: "refusals.mideaCloudCode",
        params: ["code", "said"]
    },
    {
        pattern: /^(.+) could not be reached$/s,
        key: "refusals.accountUnreachable",
        params: ["name"]
    },
    {
        pattern: /^The relay refused it \((\d+)\)\.$/,
        key: "refusals.relayStatus",
        params: ["status"]
    }
];

/** The outage headlines `reachability` writes into an event's label. */
const OUTAGES: readonly {
    readonly pattern: RegExp;
    readonly key: PlacesKey;
    readonly params: readonly string[];
}[] = [
    {
        pattern: /^Every camera(?: at (.+))? stopped answering$/s,
        key: "outage.every",
        params: ["place"]
    },
    {
        pattern: /^(.+) stopped answering - the only one of (\d+)(?: at (.+))?$/s,
        key: "outage.only",
        params: ["camera", "total", "place"]
    },
    {
        pattern: /^(.+) stopped answering - (\d+) of (\d+)(?: at (.+))? have$/s,
        key: "outage.some",
        params: ["camera", "down", "total", "place"]
    },
    { pattern: /^(.+) stopped answering$/s, key: "outage.one", params: ["camera"] }
];

export function placesRefusalText(t: PlacesTranslator, message: string): string {
    const key = EXACT.get(message);
    if (key) return t(key);
    const cannot = /^A (.+) cannot be told to (.+)$/.exec(message);
    const kind = cannot ? KIND_BY_WORD.get(cannot[1] ?? "") : undefined;
    const action = cannot ? ACTION_BY_VERB.get(cannot[2] ?? "") : undefined;
    // An ICU selector cannot hold a hyphen, so "turn-on" is asked as "turnOn".
    if (kind && action)
        return t("refusals.kindCannot", {
            kind,
            action: action.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase())
        });
    for (const { pattern, key: shaped, params } of OUTAGES) {
        const found = pattern.exec(message);
        if (!found) continue;
        const values: Record<string, string | number> = {};
        params.forEach((name, index) => {
            const value = found[index + 1];
            values[name] =
                name === "place"
                    ? (value ?? "")
                    : /^\d+$/.test(value ?? "")
                      ? Number(value)
                      : (value ?? "");
        });
        values.hasPlace = values.place ? "yes" : "no";
        return t(shaped, values);
    }
    for (const { pattern, key: shaped, params, words } of SHAPED) {
        const found = pattern.exec(message);
        if (!found) continue;
        const values: Record<string, string> = Object.fromEntries(
            params.map((name, index) => [name, found[index + 1] ?? ""])
        );
        return t(shaped, words ? words(t, values) : values);
    }
    return message;
}

/** Every sentence the table knows, for the test that holds each thrown one to it. */
export const KNOWN_PLACES_REFUSALS: readonly string[] = [...EXACT.keys()];
