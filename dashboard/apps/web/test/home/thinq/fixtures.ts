/**
 * LG ThinQ Connect answers, shaped as LG's API returns them (a device list
 * entry, a profile and a state per device type), with fixture ids and names.
 */

export const AIR_CONDITIONER = {
    deviceId: "fixture-ac-0001",
    deviceInfo: {
        deviceType: "DEVICE_AIR_CONDITIONER",
        modelName: "FIXTURE_AC_MODEL",
        alias: "Fixture air conditioner",
        reportable: true
    }
};

export const AIR_CONDITIONER_PROFILE = {
    notification: { push: ["WATER_IS_FULL"] },
    property: {
        airConJobMode: {
            currentJobMode: {
                mode: ["r", "w"],
                type: "enum",
                value: { r: ["AIR_CLEAN", "COOL", "AIR_DRY"], w: ["AIR_CLEAN", "COOL", "AIR_DRY"] }
            }
        },
        airFlow: {
            windStrength: {
                mode: ["r", "w"],
                type: "enum",
                value: { r: ["LOW", "MID", "HIGH", "AUTO"], w: ["LOW", "MID", "HIGH", "AUTO"] }
            }
        },
        operation: {
            airCleanOperationMode: { mode: ["w"], type: "enum", value: { w: ["START", "STOP"] } },
            airConOperationMode: {
                mode: ["r", "w"],
                type: "enum",
                value: { r: ["POWER_ON", "POWER_OFF"], w: ["POWER_ON", "POWER_OFF"] }
            }
        },
        powerSave: {
            powerSaveEnabled: {
                mode: ["r", "w"],
                type: "boolean",
                value: { r: [false, true], w: [false, true] }
            }
        },
        temperature: {
            currentTemperature: { mode: ["r"], type: "number" },
            targetTemperature: {
                mode: ["r", "w"],
                type: "range",
                value: { r: { min: 18, max: 30, step: 1 }, w: { min: 18, max: 30, step: 1 } }
            }
        },
        filterInfo: {
            usedTime: { mode: ["r"], type: "number" }
        },
        // A type LG's own SDK leaves to each model: not drawn.
        customList: { entries: { mode: ["r"], type: "list" } }
    }
};

export const AIR_CONDITIONER_STATE = {
    airConJobMode: { currentJobMode: "COOL" },
    airFlow: { windStrength: "MID" },
    operation: { airConOperationMode: "POWER_ON" },
    powerSave: { powerSaveEnabled: false },
    temperature: { currentTemperature: 25, targetTemperature: 19, unit: "C" },
    filterInfo: { usedTime: 180 }
};

export const WASHER = {
    deviceId: "fixture-washer-0001",
    deviceInfo: { deviceType: "DEVICE_WASHER", modelName: "FIXTURE_WASHER_MODEL", alias: "" }
};

export const WASHER_PROFILE = {
    notification: { push: ["WASHING_IS_COMPLETE"] },
    property: [
        {
            location: { locationName: "MAIN" },
            detergent: { detergentSetting: "NORMAL" },
            operation: {
                washerOperationMode: {
                    mode: ["w"],
                    type: "enum",
                    value: { w: ["START", "STOP", "POWER_OFF", "POWER_ON"] }
                }
            },
            runState: {
                currentState: {
                    mode: ["r"],
                    type: "enum",
                    value: { r: ["POWER_OFF", "INITIAL", "RUNNING", "RINSING", "END"] }
                }
            },
            timer: {
                relativeHourToStart: {
                    mode: ["r", "w"],
                    type: "range",
                    value: {
                        r: { except: [], max: 19, min: 1, step: 1 },
                        w: { except: [], max: 19, min: 1, step: 1 }
                    }
                },
                remainMinute: {
                    mode: ["r"],
                    type: "range",
                    value: { r: { except: [], max: 59, min: 0, step: 1 } }
                }
            }
        }
    ]
};

export const WASHER_STATE = [
    {
        location: { locationName: "MAIN" },
        runState: { currentState: "RINSING" },
        timer: { relativeHourToStart: 0, remainMinute: 45 }
    }
];

export const FRIDGE = {
    deviceId: "fixture-fridge-0001",
    deviceInfo: {
        deviceType: "DEVICE_REFRIGERATOR",
        modelName: "FIXTURE_FRIDGE_MODEL",
        alias: "Fixture fridge"
    }
};

export const FRIDGE_PROFILE = {
    property: {
        temperature: [
            {
                locationName: "FRIDGE",
                targetTemperature: {
                    mode: ["r", "w"],
                    type: "range",
                    value: { r: { min: 1, max: 7, step: 1 }, w: { min: 1, max: 7, step: 1 } }
                },
                unit: { mode: ["r"], type: "enum", value: { r: ["C", "F"] } }
            },
            {
                locationName: "FREEZER",
                targetTemperature: {
                    mode: ["r", "w"],
                    type: "range",
                    value: {
                        r: { min: -23, max: -15, step: 1 },
                        w: { min: -23, max: -15, step: 1 }
                    }
                }
            }
        ],
        refrigeration: {
            expressMode: {
                mode: ["r", "w"],
                type: "boolean",
                value: { r: [false, true], w: [false, true] }
            }
        }
    }
};

export const FRIDGE_STATE = {
    temperature: [
        { locationName: "FRIDGE", targetTemperature: 3, unit: "C" },
        { locationName: "FREEZER", targetTemperature: -18, unit: "C" }
    ],
    refrigeration: { expressMode: false }
};

export const WASHTOWER = {
    deviceId: "fixture-tower-0001",
    deviceInfo: {
        deviceType: "DEVICE_WASHTOWER",
        modelName: "FIXTURE_TOWER_MODEL",
        alias: "Fixture tower"
    }
};

export const WASHTOWER_PROFILE = {
    washer: {
        property: {
            operation: {
                washerOperationMode: {
                    mode: ["w"],
                    type: "enum",
                    value: { w: ["START", "STOP", "POWER_OFF", "POWER_ON"] }
                }
            },
            runState: {
                currentState: { mode: ["r"], type: "enum", value: { r: ["POWER_OFF", "RUNNING"] } }
            }
        }
    },
    dryer: {
        property: {
            runState: {
                currentState: { mode: ["r"], type: "enum", value: { r: ["POWER_OFF", "DRYING"] } }
            }
        }
    }
};

export const WASHTOWER_STATE = {
    washer: { runState: { currentState: "RUNNING" } },
    dryer: { runState: { currentState: "POWER_OFF" } }
};
