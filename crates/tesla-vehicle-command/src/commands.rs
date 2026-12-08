// SPDX-License-Identifier: MIT OR Apache-2.0

use prost::Message;

use crate::CommandError;
use crate::domain::Domain;
use crate::proto::car_server::action::ActionMsg;
use crate::proto::car_server::charging_start_stop_action::ChargingAction;
use crate::proto::car_server::hvac_temperature_adjustment_action::Temperature;
use crate::proto::car_server::hvac_temperature_adjustment_action::temperature::Type as TempType;
use crate::proto::car_server::result_reason::Reason;
use crate::proto::car_server::vehicle_action::VehicleActionMsg;
use crate::proto::car_server::vehicle_control_window_action::Action as WindowAction;
use crate::proto::car_server::{
    Action, ActionStatus, ChargePortDoorClose, ChargePortDoorOpen, ChargingSetLimitAction,
    ChargingStartStopAction, HvacAutoAction, HvacSetPreconditioningMaxAction,
    HvacSteeringWheelHeaterAction, HvacTemperatureAdjustmentAction, OperationStatusE as CarStatus,
    Response, SetChargingAmpsAction, VehicleAction, VehicleControlFlashLightsAction,
    VehicleControlHonkHornAction, VehicleControlSetSentryModeAction, VehicleControlWindowAction,
    Void,
};
use crate::proto::errors::GenericErrorE;
use crate::proto::vcsec::command_status::SubMessage as CommandSub;
use crate::proto::vcsec::from_vcsec_message::SubMessage as VcsecSub;
use crate::proto::vcsec::unsigned_message::SubMessage as UnsignedSub;
use crate::proto::vcsec::{
    ClosureMoveRequest, ClosureMoveTypeE, FromVcsecMessage, OperationStatusE as VcsecStatus,
    RkeActionE, UnsignedMessage,
};

pub(crate) fn lock() -> Vec<u8> {
    rke(RkeActionE::RkeActionLock)
}

pub(crate) fn unlock() -> Vec<u8> {
    rke(RkeActionE::RkeActionUnlock)
}

pub(crate) fn climate(on: bool) -> Vec<u8> {
    car(VehicleActionMsg::HvacAutoAction(HvacAutoAction {
        power_on: on,
        manual_override: false,
    }))
}

pub(crate) fn temperatures(driver: f32, passenger: f32) -> Result<Vec<u8>, CommandError> {
    check_temp(driver)?;
    check_temp(passenger)?;
    Ok(car(VehicleActionMsg::HvacTemperatureAdjustmentAction(
        HvacTemperatureAdjustmentAction {
            driver_temp_celsius: driver,
            passenger_temp_celsius: passenger,
            level: Some(Temperature {
                r#type: Some(TempType::TempMax(Void {})),
            }),
            ..HvacTemperatureAdjustmentAction::default()
        },
    )))
}

pub(crate) fn charge_start() -> Vec<u8> {
    charge(ChargingAction::Start(Void {}))
}

pub(crate) fn charge_stop() -> Vec<u8> {
    charge(ChargingAction::Stop(Void {}))
}

pub(crate) fn charge_limit(percent: i32) -> Result<Vec<u8>, CommandError> {
    if !(0..=100).contains(&percent) {
        return Err(CommandError::InvalidChargeLimit);
    }
    Ok(car(VehicleActionMsg::ChargingSetLimitAction(
        ChargingSetLimitAction { percent },
    )))
}

pub(crate) fn charging_amps(amps: i32) -> Result<Vec<u8>, CommandError> {
    if !(1..=1000).contains(&amps) {
        return Err(CommandError::InvalidAmps);
    }
    Ok(car(VehicleActionMsg::SetChargingAmpsAction(
        SetChargingAmpsAction {
            charging_amps: amps,
        },
    )))
}

pub(crate) fn honk() -> Vec<u8> {
    car(VehicleActionMsg::VehicleControlHonkHornAction(
        VehicleControlHonkHornAction {},
    ))
}

pub(crate) fn flash() -> Vec<u8> {
    car(VehicleActionMsg::VehicleControlFlashLightsAction(
        VehicleControlFlashLightsAction {},
    ))
}

pub(crate) fn sentry(on: bool) -> Vec<u8> {
    car(VehicleActionMsg::VehicleControlSetSentryModeAction(
        VehicleControlSetSentryModeAction { on },
    ))
}

pub(crate) fn windows(vent: bool) -> Vec<u8> {
    let action = if vent {
        WindowAction::Vent(Void {})
    } else {
        WindowAction::Close(Void {})
    };
    car(VehicleActionMsg::VehicleControlWindowAction(
        VehicleControlWindowAction {
            action: Some(action),
        },
    ))
}

pub(crate) fn charge_port(open: bool) -> Vec<u8> {
    car(if open {
        VehicleActionMsg::ChargePortDoorOpen(ChargePortDoorOpen {})
    } else {
        VehicleActionMsg::ChargePortDoorClose(ChargePortDoorClose {})
    })
}

pub(crate) fn defrost(on: bool) -> Vec<u8> {
    car(VehicleActionMsg::HvacSetPreconditioningMaxAction(
        HvacSetPreconditioningMaxAction {
            on,
            manual_override: false,
            manual_override_mode: Vec::new(),
        },
    ))
}

pub(crate) fn steering_wheel_heater(on: bool) -> Vec<u8> {
    car(VehicleActionMsg::HvacSteeringWheelHeaterAction(
        HvacSteeringWheelHeaterAction { power_on: on },
    ))
}

/// Rear trunk: the vehicle opens it, or closes it on cars with a powered liftgate.
pub(crate) fn rear_trunk() -> Vec<u8> {
    closure(ClosureMoveRequest {
        rear_trunk: i32::from(ClosureMoveTypeE::ClosureMoveTypeMove),
        ..ClosureMoveRequest::default()
    })
}

/// Front trunk: opens only.
pub(crate) fn front_trunk() -> Vec<u8> {
    closure(ClosureMoveRequest {
        front_trunk: i32::from(ClosureMoveTypeE::ClosureMoveTypeOpen),
        ..ClosureMoveRequest::default()
    })
}

fn closure(request: ClosureMoveRequest) -> Vec<u8> {
    UnsignedMessage {
        sub_message: Some(UnsignedSub::ClosureMoveRequest(request)),
    }
    .encode_to_vec()
}

pub(crate) fn interpret(domain: Domain, payload: &[u8]) -> Result<(), CommandError> {
    if payload.is_empty() {
        return Ok(());
    }
    match domain {
        Domain::VehicleSecurity => interpret_vcsec(payload),
        Domain::Infotainment => interpret_car(payload),
    }
}

fn rke(action: RkeActionE) -> Vec<u8> {
    UnsignedMessage {
        sub_message: Some(UnsignedSub::RkeAction(i32::from(action))),
    }
    .encode_to_vec()
}

fn charge(action: ChargingAction) -> Vec<u8> {
    car(VehicleActionMsg::ChargingStartStopAction(
        ChargingStartStopAction {
            charging_action: Some(action),
        },
    ))
}

fn car(action: VehicleActionMsg) -> Vec<u8> {
    Action {
        action_msg: Some(ActionMsg::VehicleAction(VehicleAction {
            vehicle_action_msg: Some(action),
        })),
    }
    .encode_to_vec()
}

fn check_temp(value: f32) -> Result<(), CommandError> {
    if value.is_finite() && (0.0..=50.0).contains(&value) {
        Ok(())
    } else {
        Err(CommandError::InvalidTemperature)
    }
}

fn interpret_vcsec(payload: &[u8]) -> Result<(), CommandError> {
    let message = FromVcsecMessage::decode(payload).map_err(|_| CommandError::BadResponse {
        may_have_succeeded: true,
    })?;
    match message.sub_message {
        Some(VcsecSub::NominalError(error)) => Err(CommandError::nominal(
            Domain::VehicleSecurity,
            generic_error(error.generic_error),
        )),
        Some(VcsecSub::CommandStatus(status)) => match status.operation_status {
            code if code == i32::from(VcsecStatus::OperationstatusWait) => Err(CommandError::Busy),
            code if code == i32::from(VcsecStatus::OperationstatusError) => {
                if let Some(CommandSub::WhitelistOperationStatus(whitelist)) = &status.sub_message
                    && whitelist.whitelist_operation_information != 0
                {
                    return Err(CommandError::Whitelist(
                        whitelist.whitelist_operation_information,
                    ));
                }
                Err(CommandError::nominal(
                    Domain::VehicleSecurity,
                    "command failed",
                ))
            }
            _ => Ok(()),
        },
        _ => Ok(()),
    }
}

fn interpret_car(payload: &[u8]) -> Result<(), CommandError> {
    let response = Response::decode(payload).map_err(|_| CommandError::BadResponse {
        may_have_succeeded: true,
    })?;
    let Some(status) = response.action_status else {
        return Ok(());
    };
    if status.result != i32::from(CarStatus::OperationstatusError) {
        return Ok(());
    }
    Err(CommandError::nominal(
        Domain::Infotainment,
        reason_text(&status),
    ))
}

fn reason_text(status: &ActionStatus) -> String {
    match status
        .result_reason
        .as_ref()
        .and_then(|reason| reason.reason.as_ref())
    {
        Some(Reason::PlainText(text)) if !text.is_empty() => text.clone(),
        _ => "unspecified error".to_owned(),
    }
}

fn generic_error(code: i32) -> &'static str {
    match GenericErrorE::try_from(code) {
        Ok(GenericErrorE::GenericerrorClosuresOpen) => "closures open",
        Ok(GenericErrorE::GenericerrorAlreadyOn) => "already on",
        Ok(GenericErrorE::GenericerrorDisabledForUserCommand) => "disabled for user command",
        Ok(GenericErrorE::GenericerrorVehicleNotInPark) => "vehicle not in park",
        Ok(GenericErrorE::GenericerrorUnauthorized) => "unauthorized",
        Ok(GenericErrorE::GenericerrorNotAllowedOverTransport) => "not allowed over this transport",
        Ok(GenericErrorE::GenericerrorUnknown) => "unknown vehicle error",
        _ => "vehicle error",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vehicle_action(bytes: &[u8]) -> VehicleActionMsg {
        let action = Action::decode(bytes).expect("action");
        match action.action_msg {
            Some(ActionMsg::VehicleAction(VehicleAction {
                vehicle_action_msg: Some(msg),
            })) => msg,
            other => panic!("not a vehicle action: {other:?}"),
        }
    }

    #[test]
    fn closures_target_the_right_trunk_with_the_right_move() {
        let front = UnsignedMessage::decode(front_trunk().as_slice()).expect("vcsec");
        let Some(UnsignedSub::ClosureMoveRequest(request)) = front.sub_message else {
            panic!("not a closure request");
        };
        assert_eq!(
            request.front_trunk,
            i32::from(ClosureMoveTypeE::ClosureMoveTypeOpen)
        );
        assert_eq!(request.rear_trunk, 0);
        let rear = UnsignedMessage::decode(rear_trunk().as_slice()).expect("vcsec");
        let Some(UnsignedSub::ClosureMoveRequest(request)) = rear.sub_message else {
            panic!("not a closure request");
        };
        assert_eq!(
            request.rear_trunk,
            i32::from(ClosureMoveTypeE::ClosureMoveTypeMove)
        );
        assert_eq!(request.front_trunk, 0);
    }

    #[test]
    fn infotainment_actions_carry_their_switch() {
        assert!(matches!(
            vehicle_action(&sentry(true)),
            VehicleActionMsg::VehicleControlSetSentryModeAction(
                VehicleControlSetSentryModeAction { on: true }
            )
        ));
        assert!(matches!(
            vehicle_action(&windows(true)),
            VehicleActionMsg::VehicleControlWindowAction(VehicleControlWindowAction {
                action: Some(WindowAction::Vent(_))
            })
        ));
        assert!(matches!(
            vehicle_action(&windows(false)),
            VehicleActionMsg::VehicleControlWindowAction(VehicleControlWindowAction {
                action: Some(WindowAction::Close(_))
            })
        ));
        assert!(matches!(
            vehicle_action(&charge_port(true)),
            VehicleActionMsg::ChargePortDoorOpen(_)
        ));
        assert!(matches!(
            vehicle_action(&charge_port(false)),
            VehicleActionMsg::ChargePortDoorClose(_)
        ));
        assert!(matches!(
            vehicle_action(&defrost(false)),
            VehicleActionMsg::HvacSetPreconditioningMaxAction(HvacSetPreconditioningMaxAction {
                on: false,
                ..
            })
        ));
        assert!(matches!(
            vehicle_action(&steering_wheel_heater(true)),
            VehicleActionMsg::HvacSteeringWheelHeaterAction(HvacSteeringWheelHeaterAction {
                power_on: true
            })
        ));
    }
}
