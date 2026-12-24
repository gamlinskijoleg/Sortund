import numpy as np
import pytest

from app.ml import gender_model
from app.ml.gender_model import GenderModel


def test_female_probability_is_a_logistic_of_the_standardised_embedding():
    model = GenderModel(
        mean=np.array([1.0, 0.0]), scale=np.array([2.0, 1.0]), coef=np.array([1.0, -1.0]), intercept=0.5
    )
    # ((3 - 1) / 2) * 1 + (1 - 0) * -1 + 0.5 = 0.5
    assert model.female_probability(np.array([3.0, 1.0])) == pytest.approx(1 / (1 + np.exp(-0.5)))


def test_saved_model_loads_back(tmp_path):
    path = tmp_path / "gender.npz"
    GenderModel(np.zeros(3), np.ones(3), np.array([0.1, 0.2, 0.3]), -0.4).save(path)
    loaded = gender_model.load(path)
    assert loaded.intercept == pytest.approx(-0.4)
    assert loaded.coef.tolist() == pytest.approx([0.1, 0.2, 0.3])


def test_missing_model_means_the_mtg_head_decides(tmp_path):
    assert gender_model.load(tmp_path / "absent.npz") is None


def test_the_shipped_model_matches_the_embedding_size():
    model = gender_model.load()
    assert model is not None
    assert model.coef.shape == (1280,)
