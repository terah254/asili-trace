import pytest

from app.features import DeliveryFeatures


@pytest.fixture
def ordinary() -> DeliveryFeatures:
    """A typical delivery in the synthetic data: about the farmer's usual weight, mid-morning."""
    return DeliveryFeatures(
        weightKg=75,
        weightVsFarmerMedian=1.05,
        deliveryKgPerHa=125,
        hourOfDay=10.5,
        clerkDeliveriesToday=3,
        weightVsPointMedian=1.0,
    )


@pytest.fixture
def night_spike() -> DeliveryFeatures:
    """Eight times the farmer's usual weight, delivered at 02:30."""
    return DeliveryFeatures(
        weightKg=600,
        weightVsFarmerMedian=8,
        deliveryKgPerHa=1000,
        hourOfDay=2.5,
        clerkDeliveriesToday=3,
        weightVsPointMedian=8,
    )
