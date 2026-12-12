"""Independent virtual sensor modules for ECONEX (all outputs labelled SIMULATED)."""

from .classroom_sensor import ClassroomVirtualSensor
from .lab_sensor import LabVirtualSensor
from .washroom_sensor import WashroomVirtualSensor
from .seminar_sensor import SeminarVirtualSensor
from .canteen_sensor import CanteenVirtualSensor
from .sensor_manager import SensorManager

__all__ = [
    "ClassroomVirtualSensor",
    "LabVirtualSensor",
    "WashroomVirtualSensor",
    "SeminarVirtualSensor",
    "CanteenVirtualSensor",
    "SensorManager",
]
